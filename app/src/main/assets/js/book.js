/*
 * book.js — A shared notebook on screen (docs/specs/sync.md). For now only step 3 of its plan: a test panel in
 * Settings of test builds ("Tally Dev"), to try the merge (sync.js) on real phones by passing files by hand: Share this
 * notebook, Join from a file, Save my file (sent on with any app), Merge a file, Leave. Its texts are English only and
 * not in the catalogues: the panel goes when the real screens of §7 come (the folder, the QR, encryption), and every
 * text there is translated. Applying a merge (bookApply) is the real one.
 */
"use strict";

/* a test build: its version ends in "-dev" or "-dev.<run>" (app/build.gradle's versionNameSuffix) */
function devBuild() {
  try {
    return !!(window.Android && Android.getVersion && /-dev(\.\d+)?$/.test(Android.getVersion()));
  } catch (e) {
    return false;
  }
}
/* what the picked file is for: "join" or "merge" (onRestorePicked hands it to bookPicked), null for a restore */
let BOOK_PICK = null;

/* Puts a merge's result in place (bookMerge): an Undo still on screen goes first, since its copy of the lists is from
   before and would take the other phones' entries out again (spec §5.6); then saves and says what came. */
function bookApply(r) {
  dropUndo();
  S = r.s;
  commit();
  const names = S.sync.members,
    got = Object.keys(r.got).map(d => r.got[d] + " from " + ((names[d] && names[d].name) || d));
  snack(
    r.kept.length
      ? "Kept " + r.kept.map(k => k.name).join(", ") + ": another phone still uses it"
      : got.length
        ? "New entries: " + got.join(", ")
        : r.changed
          ? "Merged"
          : "Nothing new"
  );
}
/* the code is shown only after a tap (anyone who sees it can open the notebook) */
let BOOK_SHOW = false;
/* Settings → Shared notebook (test) */
function bookTestHtml() {
  const y = S.sync,
    btn = (act, t) => '<button class="btn tonal" data-act="' + act + '">' + t + '</button><div class="gap"></div>',
    head =
      '<div class="gap"></div><div class="card"><h3>Shared notebook (test)</h3>' +
      '<p class="muted small" style="margin:0">Test builds only.</p><div class="gap"></div>';
  if (!y)
    return (
      head +
      '<label class="small muted" for="book-name">This phone’s name</label>' +
      '<input id="book-name" class="field" maxlength="40" value="Phone"><div class="gap"></div>' +
      btn("book-make", "Make a shared notebook in a folder") +
      btn("book-scan", "Join: scan the QR") +
      '<label class="small muted" for="book-code">… or type the code from the other phone</label>' +
      '<input id="book-code" class="field" autocomplete="off" spellcheck="false"><div class="gap"></div>' +
      btn("book-join-code", "Join with the code") +
      '<p class="muted small" style="margin:0">By hand, without a folder:</p><div class="gap"></div>' +
      btn("book-start", "Share this notebook") +
      btn("book-join", "Join from a file") +
      "</div>"
    );
  const members = Object.keys(y.members)
      .map(d => esc(y.members[d].name || d) + (d === y.dev ? " (this phone)" : ""))
      .join(", "),
    st = y.key && window.Android && Android.bookStatus ? JSON.parse(Android.bookStatus() || "{}") : null;
  return (
    head +
    '<p class="muted small" style="margin:0">Phones: ' +
    members +
    (st
      ? "<br>Folder: " + (st.usable ? "ready" : "needs picking again") + (BOOK_ERR ? " (" + esc(BOOK_ERR) + ")" : "")
      : "") +
    '</p><div class="gap"></div>' +
    (y.key
      ? (BOOK_SHOW
          ? '<p class="small muted" style="margin:0">Anyone who sees this code can open your notebook.</p>' +
            '<div class="gap"></div><div id="book-qr" style="max-width:280px;margin:0 auto"></div><div class="gap"></div>' +
            '<p class="small" style="word-break:break-all;margin:0" id="book-code-text">' +
            esc(bookCode(y, y.name)) +
            '</p><div class="gap"></div>' +
            btn("book-copy", "Copy code")
          : btn("book-show", "Show code to add a phone")) +
        btn("book-now", "Sync now") +
        btn("book-again", "Pick the folder again")
      : btn("book-send", "Save my file") + btn("book-merge", "Merge a file")) +
    btn("book-leave", "Leave") +
    "</div>"
  );
}
/* the panel's buttons (events.js) */
function bookAct(act) {
  if (act === "book-start") {
    bookStart(S, { book: bookNewId(), dev: bookNewId(), name: bookTyped() });
    commit();
    snack("Shared. Save your file and send it to the other phone");
  } else if (act === "book-make") {
    BOOK_FOLDER_FOR = { make: bookTyped() };
    Android.pickBookFolder();
  } else if (act === "book-join-code") {
    const el = /** @type {HTMLInputElement} */ ($("#book-code")),
      code = bookCodeRead(el && el.value);
    if (!code) return snack("That isn’t a shared notebook’s code");
    BOOK_FOLDER_FOR = { join: code, name: bookTyped() };
    Android.pickBookFolder();
  } else if (act === "book-again") {
    BOOK_FOLDER_FOR = { again: true };
    Android.pickBookFolder();
  } else if (act === "book-show") {
    BOOK_SHOW = true;
    render();
    bookQrRedraw();
  } else if (act === "book-scan") {
    const name = bookTyped();
    $("#pop").innerHTML =
      '<div class="pop scrim"><div class="dialog" role="dialog" aria-modal="true" aria-label="Scan the QR">' +
      "<h2>Scan the QR</h2>" +
      '<p class="muted small">Point at the QR on the other phone: Settings → Shared notebook → Show code.</p>' +
      '<video id="book-video" style="width:100%;border-radius:8px;background:#000"></video>' +
      '<div class="dlg-act"><button class="btn text" data-act="book-scan-close">Cancel</button></div></div></div>';
    bookScan(
      /** @type {HTMLVideoElement} */ ($("#book-video")),
      code => {
        closePop();
        snack("Found “" + (code.name || code.book) + "”. Now pick the shared folder");
        BOOK_FOLDER_FOR = { join: code, name };
        Android.pickBookFolder();
      },
      () => {
        closePop();
        snack("The camera didn’t open. Type the code instead");
      }
    );
  } else if (act === "book-scan-close") {
    bookScanStop();
    closePop();
  } else if (act === "book-copy") {
    try {
      navigator.clipboard.writeText(bookCode(S.sync, S.sync.name));
      snack("Code copied");
    } catch (e) {}
  } else if (act === "book-now") {
    bookWriteNow();
    bookPoll();
    snack("Syncing");
  } else if (act === "book-join" || act === "book-merge") {
    BOOK_PICK = act === "book-join" ? "join" : "merge";
    pickRestoreFile();
  } else if (act === "book-send") {
    bookStamp(S);
    save();
    saveOut(
      "tally-share-" + S.sync.name.replace(/[^\p{L}\p{N}]+/gu, "-") + ".json",
      "application/json",
      JSON.stringify(bookOut(S))
    );
  } else if (act === "book-leave")
    askDialog("Leave the shared notebook?", "This phone keeps its copy as a notebook of its own.", "Leave", () => {
      const keyed = !!S.sync.key;
      delete S.sync;
      BOOK_SHOW = false;
      BOOK_LAST = "";
      BOOK_SEEN.clear();
      if (keyed && window.Android && Android.bookForget) Android.bookForget();
      commit();
      snack("Left the shared notebook");
    });
}
/* a picked file for Join or Merge (BOOK_PICK): another phone's file, checked (bookIn) */
function bookPicked(text) {
  const why = BOOK_PICK;
  BOOK_PICK = null;
  let o = null;
  try {
    o = JSON.parse(String(text).replace(/^\uFEFF/, ""));
  } catch (e) {}
  if (why === "merge") {
    const r = S.sync && bookIn(o, S.sync.book);
    if (!r) return snack("That isn’t a file of this shared notebook");
    if (r.dev === S.sync.dev) return snack("That’s this phone’s own file");
    return bookApply(bookMerge(S, [r]));
  }
  const r = o && typeof o.book === "string" ? bookIn(o, o.book) : null;
  if (!r) return snack("That isn’t a shared notebook’s file");
  const name = bookTyped(),
    join = () => bookApply(bookJoin(S, { book: r.book, dev: bookNewId(), name }, [r])),
    empty = !S.accounts.length && !S.txns.length && !S.loans.length && !S.assets.length;
  if (empty) return join();
  askDialog(
    "Join “" + (r.name || r.book) + "”?",
    "This phone’s notebook will be replaced. A backup is saved first.",
    "Save backup and join",
    () => saveBackup(join)
  );
}

/* ---- a shared notebook in a folder (spec §7: make, join with the code, leave) ---- */
/* a new id of letters and digits (a notebook's, a phone's) */
const bookNewId = () => (newId() + newId()).replace(/[^A-Za-z0-9]/g, "").slice(0, 16);
/* The code another phone joins with (the QR's text, §8): "tally1:<notebook>:<key>:<name>"; its parts, or null. */
const bookCode = (y, name) => "tally1:" + y.book + ":" + y.key + ":" + encodeURIComponent(name || "");
function bookCodeRead(t) {
  const m = /^tally1:([A-Za-z0-9]{1,32}):([A-Za-z0-9_-]{43}):(.*)$/.exec(String(t || "").trim());
  if (!m) return null;
  let name = "";
  try {
    name = decodeURIComponent(m[3]).slice(0, 40);
  } catch (e) {}
  return { book: m[1], key: m[2], name };
}
/* what the folder picker is for: {make: name} or {join: code parts, name}; answered in onBookFolder */
let BOOK_FOLDER_FOR = /** @type {any} */ (null);
/* this phone's name as typed in the panel */
function bookTyped() {
  const el = /** @type {HTMLInputElement} */ ($("#book-name"));
  return ((el && el.value) || "").trim().slice(0, 40) || "Phone";
}
/* window.tallyBookFolder(err): the folder for making or joining was picked ("") or not (null, or a problem's code) */
function onBookFolder(err) {
  const what = BOOK_FOLDER_FOR;
  BOOK_FOLDER_FOR = null;
  if (err) return snack(nativeErr(err));
  if (err !== "" || !what) return;
  if (what.make != null) bookMakeIn(what.make);
  else if (what.join) bookJoinIn(what.join, what.name);
  else if (what.again) {
    snack("Folder picked again");
    bookWriteSoon();
    bookPoll();
  }
}
/* Make: this notebook becomes the shared one, in the folder just picked */
async function bookMakeIn(name) {
  if (S.sync) return;
  bookStart(S, { book: bookNewId(), dev: bookNewId(), name, key: bookNewKey() });
  commit();
  try {
    Android.bookWrite(BOOK_FILE, await bookBookFile(S.sync, name));
  } catch (e) {}
  bookWriteNow();
  render();
  snack("Shared. Show the code on the other phone to add it");
}
/* Join: the folder must hold this code's notebook (tally-book.json opens with its key); then every phone's file there
   is read and opened, and the phone joins, once a backup of its own notebook is saved when it has one (§7.2) */
function bookJoinIn(code, name) {
  const done = () => (BOOK_CB = null),
    fail = msg => {
      done();
      snack(msg);
    };
  BOOK_CB = {
    list(o) {
      if (!o || o.error || !Array.isArray(o.files)) return fail(nativeErr((o && o.error) || "folder_gone"));
      const names = o.files.map(f => f.name);
      if (!names.includes(BOOK_FILE)) return fail("This folder holds no shared notebook");
      BOOK_CB.read = async r => {
        const book = r[BOOK_FILE];
        if (!book || !(await bookBookOk(book.text || "", code.book, code.key)))
          return fail("This folder holds another shared notebook");
        const y = { book: code.book, key: code.key, dev: "" },
          states = [];
        for (const n of names)
          if (n !== BOOK_FILE && r[n] && r[n].text) states.push(await bookMemberRead(r[n].text, y));
        done();
        bookJoinAsk(code, name, states.filter(Boolean));
      };
      BOOK_CB.list = null;
      Android.bookRead(JSON.stringify(names));
    },
  };
  Android.bookList();
}
function bookJoinAsk(code, name, states) {
  const join = () => {
      bookApply(bookJoin(S, { book: code.book, dev: bookNewId(), name, key: code.key }, states));
      bookWriteNow();
      render();
    },
    empty = !S.accounts.length && !S.txns.length && !S.loans.length && !S.assets.length;
  if (empty) return join();
  askDialog(
    "Join “" + (code.name || code.book) + "”?",
    "This phone’s notebook will be replaced. A backup is saved first.",
    "Save backup and join",
    () => saveBackup(join)
  );
}

/* ---- the QR (spec §8): drawn and scanned in the page, with libraries loaded only then (js/vendor/) ---- */
/* the code's QR, drawn again whenever Settings is drawn with it shown */
function bookQrRedraw() {
  const el = $("#book-qr");
  if (el && !el.innerHTML && S.sync && S.sync.key) bookQrDraw(el, bookCode(S.sync, S.sync.name)).catch(() => {});
}
/* a library's script, loaded once, and the global it defines */
function bookLib(file, name) {
  const W = /** @type {any} */ (window);
  if (W[name]) return Promise.resolve(W[name]);
  return new Promise((ok, no) => {
    const el = document.createElement("script");
    el.src = "js/vendor/" + file;
    el.onload = () => (W[name] ? ok(W[name]) : no(new Error(name)));
    el.onerror = () => no(new Error(name));
    document.head.appendChild(el);
  });
}
/* Draws text as a QR (level M) into element el: dark squares on white whatever the theme, so any camera reads it */
async function bookQrDraw(el, text) {
  const qrcode = await bookLib("qrcode.js", "qrcode"),
    q = qrcode(0, "M");
  q.addData(text);
  q.make();
  const n = q.getModuleCount(),
    quiet = 4;
  let d = "";
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += "M" + (c + quiet) + " " + (r + quiet) + "h1v1h-1z";
  const size = n + quiet * 2;
  el.innerHTML =
    '<svg viewBox="0 0 ' +
    size +
    " " +
    size +
    '" width="100%" role="img" aria-label="QR" shape-rendering="crispEdges" style="background:#fff;border-radius:8px">' +
    '<path fill="#000" d="' +
    d +
    '"/></svg>';
}
/* The camera's picture, read for a shared notebook's QR until one is found (found(code parts)) or the scan is closed.
   The camera stops as soon as the video leaves the page (closed, Back, a code found). */
let BOOK_STREAM = /** @type {MediaStream} */ (null);
function bookScanStop() {
  if (BOOK_STREAM) BOOK_STREAM.getTracks().forEach(t => t.stop());
  BOOK_STREAM = null;
}
async function bookScan(video, found, failed) {
  let jsQR;
  try {
    jsQR = await bookLib("jsQR.js", "jsQR");
    BOOK_STREAM = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
  } catch (e) {
    bookScanStop();
    return failed();
  }
  video.srcObject = BOOK_STREAM;
  video.setAttribute("playsinline", "");
  video.muted = true;
  try {
    await video.play();
  } catch (e) {}
  const canvas = document.createElement("canvas"),
    g = canvas.getContext("2d", { willReadFrequently: true });
  const look = () => {
    if (!video.isConnected || !BOOK_STREAM) return bookScanStop();
    const w = video.videoWidth,
      h = video.videoHeight;
    if (w && h) {
      const k = Math.min(1, 640 / Math.max(w, h)); // a smaller picture reads as well and much quicker
      canvas.width = Math.round(w * k);
      canvas.height = Math.round(h * k);
      g.drawImage(video, 0, 0, canvas.width, canvas.height);
      const img = g.getImageData(0, 0, canvas.width, canvas.height),
        q = jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" }),
        code = q && bookCodeRead(q.data);
      if (code) {
        bookScanStop();
        return found(code);
      }
    }
    setTimeout(look, 200);
  };
  look();
}
