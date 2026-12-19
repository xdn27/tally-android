/*
 * bookfile.js — A shared notebook's folder (docs/specs/sync.md §6): this phone's state sealed with the notebook's key
 * (AES-256-GCM, Web Crypto) and written to its own file a moment after each save (bookWriteSoon), and the other
 * phones' files read when Tally starts, comes back to the front and every minute while it is open (bookPoll), opened
 * and merged (sync.js) once no sheet or dialog is open. The shell moves the bytes (BookFolder.java); nothing here runs
 * in a notebook that isn't shared, or without a folder.
 *
 * The key is in S.sync.key (base64url, 32 bytes): on this phone it sits with the notebook it opens, which the app's
 * storage already holds in the clear; it never goes in a backup (bookPlainJson) nor in a phone's file (bookOut).
 */
"use strict";

const BOOK_FILE = "tally-book.json";
/* the text tally-book.json's check opens to: the key and the folder go together */
const BOOK_CHECK = "tally shared notebook";
const bookFileOf = dev => "tally-" + dev + ".json";
const bookBridge = () => !!(window.Android && Android.bookWrite && Android.bookList && Android.bookRead);

/* ---- bytes ---- */
const b64 = bytes => {
  let s = "";
  new Uint8Array(bytes).forEach(b => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
function unb64(t) {
  const s = atob(
    String(t)
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(String(t).length / 4) * 4, "=")
  );
  return Uint8Array.from(s, c => c.charCodeAt(0));
}
/* a new notebook key, as stored */
const bookNewKey = () => b64(crypto.getRandomValues(new Uint8Array(32)));
let BOOK_KEY = { text: "", key: /** @type {CryptoKey} */ (null) };
async function bookCryptoKey(text) {
  if (BOOK_KEY.text !== text)
    BOOK_KEY = {
      text,
      key: await crypto.subtle.importKey("raw", unb64(text), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]),
    };
  return BOOK_KEY.key;
}
/* Seals text with key (as stored) for this notebook and device: {iv, data}; the notebook and device are its
   additional data, so a file renamed to another phone's, or from another notebook, doesn't open. */
async function bookSeal(key, book, dev, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12)),
    data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(book + ":" + dev) },
      await bookCryptoKey(key),
      new TextEncoder().encode(text)
    );
  return { iv: b64(iv), data: b64(data) };
}
/* the text a sealed {iv, data} opens to, or null when it doesn't (another key, notebook or device, or changed) */
async function bookUnseal(key, book, dev, o) {
  try {
    const t = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(o.iv), additionalData: new TextEncoder().encode(book + ":" + dev) },
      await bookCryptoKey(key),
      unb64(o.data)
    );
    return new TextDecoder().decode(t);
  } catch (e) {
    return null;
  }
}
/* tally-book.json: the notebook's id and name, and a check that its key opens */
async function bookBookFile(y, name) {
  const c = await bookSeal(y.key, y.book, "book", BOOK_CHECK);
  return JSON.stringify({ tally: "book", format: 1, book: y.book, name, check: c });
}
/* whether tally-book.json's text is notebook book's, and key opens it */
async function bookBookOk(text, book, key) {
  let o = null;
  try {
    o = JSON.parse(text);
  } catch (e) {}
  if (!o || o.tally !== "book" || o.format !== 1 || o.book !== book || !o.check) return false;
  return (await bookUnseal(key, book, "book", o.check)) === BOOK_CHECK;
}
/* another phone's file opened and checked (bookIn), or null */
async function bookMemberRead(text, y) {
  let o = null;
  try {
    o = JSON.parse(text);
  } catch (e) {}
  if (!o || o.tally !== "member" || o.format !== 1 || o.book !== y.book || !BOOK_ID.test(o.dev)) return null;
  const t = await bookUnseal(y.key, y.book, o.dev, o);
  if (t == null) return null;
  try {
    const st = bookIn(JSON.parse(t), y.book);
    return st && st.dev === o.dev ? st : null;
  } catch (e) {
    return null;
  }
}

/* ---- writing this phone's file ---- */
let bookWriteT = 0;
/* how the folder last answered: "" fine, else a problem's code (Settings says it) */
let BOOK_ERR = "";
/* records the folder's problem, or none; Settings, if open, shows the change (Pick the folder again) */
function bookErr(e) {
  if (e === BOOK_ERR) return;
  BOOK_ERR = e;
  if (V.screen === "settings" && !$("#pop").innerHTML) render();
}
/* a shared notebook with its key and a folder: what the folder work needs */
const bookOn = () => !!(S.sync && S.sync.key && bookBridge() && !unreadable);
/* after a save: this phone's file is written 3 s after the last one (save() calls it) */
function bookWriteSoon() {
  if (!bookOn()) return;
  clearTimeout(bookWriteT);
  bookWriteT = setTimeout(bookWriteNow, 3000);
}
/* going to the background (window.tallyPause): a write still waiting goes now */
function bookFlush() {
  if (bookWriteT) bookWriteNow();
}
/* what this phone's file last held, without its clock and who has seen what (bookSame): the same notebook isn't
   written again, so phones that agree stop writing, and stop reading each other */
let BOOK_LAST = "";
const bookSame = o => bookText({ ...o, clock: "", members: {} }); // keys sorted: a merge rebuilds the maps in another order
async function bookWriteNow() {
  clearTimeout(bookWriteT);
  bookWriteT = 0;
  if (!bookOn()) return;
  const out = bookOut(S),
    plain = JSON.stringify(out);
  if (bookSame(out) === BOOK_LAST) return;
  BOOK_LAST = bookSame(out);
  try {
    const c = await bookSeal(S.sync.key, S.sync.book, S.sync.dev, plain);
    Android.bookWrite(
      bookFileOf(S.sync.dev),
      JSON.stringify({ tally: "member", format: 1, book: S.sync.book, dev: S.sync.dev, ...c })
    );
  } catch (e) {
    BOOK_LAST = "";
  }
}
/* window.tallyBookWrote(name, err): how a write went; a failed one is written again at the next save or poll */
function onBookWrote(name, err) {
  bookErr(err || "");
  if (err && name === bookFileOf(((S && S.sync) || {}).dev)) BOOK_LAST = "";
}

/* ---- reading the others' files ---- */
/* the files read so far, by name: their last-modified time, so one that hasn't changed isn't read again */
const BOOK_SEEN = new Map();
let BOOK_POLLING = false,
  BOOK_LIST_AT = /** @type {any} */ (null),
  /* states read and opened, waiting for the sheets and dialogs to close (spec §5.6) */
  BOOK_WAIT = /** @type {any[]} */ ([]);
/* looks for other phones' files that changed since last read */
function bookPoll() {
  if (!bookOn() || BOOK_POLLING) return;
  BOOK_POLLING = true;
  try {
    Android.bookList();
  } catch (e) {
    BOOK_POLLING = false;
  }
}
/* a one-off listing or reading in progress (joining: book.js), handed the shell's next answer instead of bookPoll */
let BOOK_CB = /** @type {any} */ (null);
/* window.tallyBookList({files} or {error}): reads the other phones' files that changed */
function onBookList(o) {
  if (BOOK_CB && BOOK_CB.list) return BOOK_CB.list(o);
  if (!bookOn() || !o || o.error || !Array.isArray(o.files)) {
    BOOK_POLLING = false;
    bookErr((o && o.error) || BOOK_ERR);
    return;
  }
  bookErr("");
  const own = bookFileOf(S.sync.dev),
    changed = o.files.filter(
      f => f && f.name !== own && f.name !== BOOK_FILE && (!f.modified || BOOK_SEEN.get(f.name) !== f.modified)
    );
  if (!changed.length) {
    BOOK_POLLING = false;
    return;
  }
  BOOK_LIST_AT = new Map(changed.map(f => [f.name, f.modified]));
  try {
    Android.bookRead(JSON.stringify(changed.map(f => f.name)));
  } catch (e) {
    BOOK_POLLING = false;
  }
}
/* window.tallyBookRead({name: {text} or {error}}): opens each, then merges them once nothing is open on screen */
async function onBookRead(o) {
  if (BOOK_CB && BOOK_CB.read) return BOOK_CB.read(o);
  try {
    if (!bookOn() || !o) return;
    const y = S.sync,
      at = BOOK_LIST_AT || new Map();
    for (const name of Object.keys(o)) {
      const r = o[name];
      if (!r || typeof r.text !== "string") continue;
      const st = await bookMemberRead(r.text, y);
      if (!st || st.dev === y.dev) continue; // another notebook's, another key's (§7.4), or a copy of this phone's
      BOOK_WAIT = BOOK_WAIT.filter(x => x.dev !== st.dev).concat(st);
      BOOK_SEEN.set(name, at.get(name));
    }
  } finally {
    BOOK_POLLING = false;
  }
  bookMergeWaiting();
}
/* the states waiting merged, now if no sheet or dialog is open, else as soon as none is (spec §5.6) */
let bookMergeT = 0;
function bookMergeWaiting() {
  clearTimeout(bookMergeT);
  if (!BOOK_WAIT.length || !bookOn()) return;
  if ($("#sheet").innerHTML || $("#sheet2").innerHTML || $("#pop").innerHTML) {
    bookMergeT = setTimeout(bookMergeWaiting, 1500);
    return;
  }
  const ins = BOOK_WAIT;
  BOOK_WAIT = [];
  const r = bookMerge(S, ins);
  if (r.changed) bookApply(r);
  else {
    /* nothing came, but who has seen what may have: kept, and written only then */
    const was = bookSame(bookOut(S));
    S.sync = r.s.sync;
    if (bookSame(bookOut(S)) !== was) save();
  }
}
/* every minute while Tally is on screen */
setInterval(() => {
  if (document.visibilityState === "visible") bookPoll();
}, 60000);
