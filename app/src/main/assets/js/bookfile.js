/*
 * bookfile.js — A shared notebook over the home Wi-Fi (docs/specs/sync.md §6): this phone's state sealed with the
 * notebook's key (AES-256-GCM, Web Crypto) and handed to the shell a moment after each save (bookWriteSoon); the shell
 * (LanSync.java) swaps it with the notebook's other phones on the same network, and what they send comes back here
 * (onLanGot), opened and merged (sync.js) once no sheet or dialog is open. Nothing here runs in a notebook that isn't
 * shared.
 *
 * The key is in S.sync.key (base64url, 32 bytes): on this phone it sits with the notebook it opens, which the app's
 * storage already holds in the clear; it never goes in a backup (bookPlainJson) nor in what a phone sends (bookOut).
 */
"use strict";

const bookBridge = () => !!(window.Android && Android.lanStart && Android.lanOffer && Android.lanSync);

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

/* §6.1's tag, from the key: the notebook's phones find each other by it, while anyone else on the network learns
   neither the notebook nor whose it is */
async function bookTag(key) {
  return b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("tally lan " + key))).slice(0, 12);
}
/* the shell's view of the network: {wifi, ip, port, on} */
function bookNet() {
  try {
    return JSON.parse(Android.lanStatus() || "{}");
  } catch (e) {
    return {};
  }
}

/* ---- this phone's state ---- */
let bookWriteT = 0;
/* a shared notebook with its key and a shell that swaps it */
const bookOn = () => !!(S.sync && S.sync.key && bookBridge() && !unreadable);
/* Starts the swapping, or keeps it going: when Tally starts, comes back to the front, makes or joins a notebook */
async function bookUp() {
  if (!bookOn()) return;
  const y = S.sync;
  try {
    Android.lanStart(await bookTag(y.key), y.dev, y.book);
  } catch (e) {
    return;
  }
  BOOK_LAST = ""; // handed again: the shell may have started afresh
  /* the phones removed (§7.4): not tried any more */
  Object.keys(y.members).forEach(d => y.members[d].out && Android.lanForget && Android.lanForget(d));
  /* what came while Tally was closed, at a quarter hour's meeting (§6.4) */
  let inbox = [];
  try {
    inbox = JSON.parse((Android.lanInbox && Android.lanInbox()) || "[]");
  } catch (e) {}
  for (const t of Array.isArray(inbox) ? inbox : []) if (typeof t === "string") await onLanGot(t);
  await bookWriteNow();
  Android.lanSync();
}
/* after a save: this phone's state goes 3 s after the last one (save() calls it) */
function bookWriteSoon() {
  if (!bookOn()) return;
  clearTimeout(bookWriteT);
  bookWriteT = setTimeout(bookWriteNow, 3000);
}
/* going to the background (window.tallyPause): a state still waiting goes now */
function bookFlush() {
  if (bookWriteT) bookWriteNow();
}
/* what this phone last handed, without its clock and who has seen what (bookSame): the same notebook isn't sealed and
   pushed again, so phones that agree stop sending each other news */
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
    /* kt: the key's tag (§6.1, public anyway): a phone with an older key learns the code changed (§7.4) */
    const kt = await bookTag(S.sync.key);
    Android.lanOffer(JSON.stringify({ tally: "member", format: 1, book: S.sync.book, dev: S.sync.dev, kt, ...c }));
    Android.lanSync(); // the news goes to the phones around now
  } catch (e) {
    BOOK_LAST = "";
  }
}

/* ---- what the others send ---- */
/* the last state taken from each phone, by its IV: the same one sent again (every swap sends) isn't opened again */
const BOOK_SEEN = new Map();
/* states opened, waiting for the sheets and dialogs to close (spec §5.6) */
let BOOK_WAIT = /** @type {any[]} */ ([]);
/* while joining (book.js): handed every state that comes, in place of the merge */
let BOOK_CB = /** @type {any} */ (null);
/* window.tallyLanGot(text): another phone's state, opened, then merged once nothing is open on screen */
async function onLanGot(text) {
  if (BOOK_CB) return BOOK_CB(text);
  if (!bookOn()) return;
  const y = S.sync;
  let o = null;
  try {
    o = JSON.parse(text);
  } catch (e) {}
  if (!o || o.dev === y.dev || BOOK_SEEN.get(o.dev) === o.iv) return;
  const m = y.members[o.dev];
  if (m && m.out) return; // removed (§7.4)
  const st = await bookMemberRead(text, y);
  if (!st && m && typeof o.kt === "string" && S.sync && o.kt !== (await bookTag(y.key))) bookCodeChanged(o.dev);
  if (!st || st.dev === y.dev || !S.sync) return; // another notebook's, another key's (§7.4), or this phone's own
  BOOK_SEEN.set(o.dev, o.iv);
  BOOK_WAIT = BOOK_WAIT.filter(x => x.dev !== st.dev).concat(st);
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
    /* nothing came, but who has seen what may have: kept, and saved only then */
    const was = bookSame(bookOut(S));
    S.sync = r.s.sync;
    if (bookSame(bookOut(S)) !== was) save();
  }
}
/* every minute while Tally is on screen: news from phones that came onto the network */
setInterval(() => {
  if (document.visibilityState === "visible" && bookOn()) Android.lanSync();
}, 60000);
