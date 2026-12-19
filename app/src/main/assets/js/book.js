/*
 * book.js — A shared notebook on screen (docs/specs/sync.md §7): Settings → Shared notebook, to share this notebook in
 * a folder a sync app keeps on every phone, add a phone with a QR, join one by scanning it (or typing its code), see
 * the phones, sync now, pick the folder again and leave. The files themselves are bookfile.js's, the merge sync.js's.
 * Test builds ("Tally Dev") also get a panel to pass a phone's file by hand, without a folder (English only, for tests).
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
/* the shell can keep a shared folder (an older shell, or a browser, cannot: the section isn't shown) */
const canBook = () => !!(window.Android && Android.pickBookFolder && Android.bookWrite);
/* what the picked file is for: "join" or "merge" (onRestorePicked hands it to bookPicked), null for a restore */
let BOOK_PICK = null;

/* a phone's name, as the notebook knows it */
const bookWho = (y, d) => (y.members[d] && y.members[d].name) || T("book.phone");
/* Puts a merge's result in place (bookMerge): an Undo still on screen goes first, since its copy of the lists is from
   before and would take the other phones' entries out again (spec §5.6); then saves and says what came. */
function bookApply(r) {
  dropUndo();
  S = r.s;
  commit();
  const devs = Object.keys(r.got),
    count = devs.reduce((n, d) => n + r.got[d], 0),
    list = l => {
      try {
        return new Intl.ListFormat(LOC.ui, { type: "conjunction" }).format(l);
      } catch (e) {
        return l.join(", ");
      }
    };
  snack(
    r.kept.length
      ? T("book.kept", { name: list(r.kept.map(k => k.name)) })
      : count
        ? T("book.got", { count, who: list(devs.map(d => bookWho(S.sync, d))) })
        : T(r.changed ? "book.synced" : "book.upToDate")
  );
}
/* the QR is shown only after a tap (anyone who sees it can open the notebook) */
let BOOK_SHOW = false;
/* when a phone last changed something: "Today 09:05", "22 Sep 18:40" */
function bookWhen(seen) {
  const ms = +String(seen || "").slice(0, 13);
  if (!ms) return "";
  const d = new Date(ms);
  return shortDay(iso(d)) + " " + timeLabel(pad(d.getHours()) + ":" + pad(d.getMinutes()));
}
/* Settings → Shared notebook (its heading is screens.js's) */
function bookHtml() {
  const y = S.sync,
    btn = (act, t, cls) =>
      '<button class="btn ' + (cls || "tonal") + '" data-act="' + act + '">' + t + '</button><div class="gap"></div>';
  if (!y)
    return (
      '<p class="muted small" style="margin:0 4px 12px">' +
      TH("book.intro") +
      "</p>" +
      btn("book-share", TH("book.share")) +
      btn("book-join-ask", TH("book.join"))
    );
  if (!y.key) return ""; // a notebook shared by hand: the test panel's
  let st = null;
  try {
    st = JSON.parse(Android.bookStatus() || "null");
  } catch (e) {}
  const lost = (st && !st.usable) || !!BOOK_ERR,
    phones = Object.keys(y.members)
      .sort((p, q) => (p === y.dev ? -1 : q === y.dev ? 1 : bookWho(y, p).localeCompare(bookWho(y, q))))
      .map(
        d =>
          '<div class="book-phone"><b>' +
          esc(bookWho(y, d)) +
          "</b>" +
          (d === y.dev ? ' <span class="muted">· ' + TH("book.thisPhone") + "</span>" : "") +
          '<div class="muted small">' +
          esc(y.members[d].seen ? T("book.changed", { when: bookWhen(y.members[d].seen) }) : T("book.notYet")) +
          "</div></div>"
      )
      .join("");
  return (
    '<div class="card"><h3>' +
    TH("book.phones") +
    "</h3>" +
    phones +
    "</div>" +
    '<div class="gap"></div>' +
    (lost
      ? '<p class="small" style="margin:0 4px 8px" id="book-lost">' +
        TH("book.folderLost") +
        "</p>" +
        btn("book-again", TH("book.folderAgain"), "filled")
      : "") +
    (BOOK_SHOW
      ? '<div class="card" id="book-add"><h3>' +
        TH("book.add") +
        '</h3><p class="muted small" style="margin:0">' +
        TH("book.warn") +
        '</p><div class="gap"></div><div id="book-qr" style="max-width:280px;margin:0 auto"></div>' +
        '<p class="vh" id="book-code-text">' +
        esc(bookCode(y, y.name)) +
        '</p><div class="gap"></div><button class="btn tonal" data-act="book-copy">' +
        TH("book.copy") +
        '</button><div class="gap"></div><button class="btn tonal" data-act="book-hide">' +
        TH("common.done") +
        '</button></div><div class="gap"></div>'
      : btn("book-show", TH("book.add"))) +
    btn("book-now", TH("book.syncNow")) +
    btn("book-leave", TH("book.leave"))
  );
}
/* Settings → Shared notebook (test): passing a phone's file by hand, without a folder, in test builds only */
function bookTestHtml() {
  const y = S.sync,
    btn = (act, t) => '<button class="btn tonal" data-act="' + act + '">' + t + '</button><div class="gap"></div>';
  if (y && y.key) return "";
  return (
    '<div class="gap"></div><div class="card"><h3>Shared notebook by hand (test)</h3>' +
    '<p class="muted small" style="margin:0">Test builds only: no folder, files passed with any app.</p>' +
    '<div class="gap"></div>' +
    (y
      ? '<p class="muted small" style="margin:0">Phones: ' +
        Object.keys(y.members)
          .map(d => esc(bookWho(y, d)) + (d === y.dev ? " (this phone)" : ""))
          .join(", ") +
        '</p><div class="gap"></div>' +
        btn("book-send", "Save my file") +
        btn("book-merge", "Merge a file") +
        btn("book-leave", "Leave")
      : '<label class="field"><span>This phone’s name</span><input id="book-hand-name" maxlength="40" value="Phone">' +
        '</label><div class="gap"></div>' +
        btn("book-start", "Share this notebook") +
        btn("book-join", "Join from a file")) +
    "</div>"
  );
}
/* a dialog of the section's own (Share, Join), kept open by its buttons: askDialog closes before its OK runs */
function bookDialog(title, body, acts) {
  $("#pop").innerHTML =
    '<div class="pop scrim" data-act="pop-bg"><div class="dialog" role="dialog" aria-modal="true" aria-label="' +
    esc(title) +
    '"><h3 class="dlg-t">' +
    esc(title) +
    "</h3>" +
    body +
    '<div class="dlg-act">' +
    acts +
    "</div></div></div>";
}
const bookBtn = (act, t) => '<button class="btn text" data-act="' + act + '">' + esc(t) + "</button>";
/* this phone's name, asked when sharing and joining: the phone's own name (Settings → About phone), else "Phone" */
function bookNameField() {
  let name = "";
  try {
    name = (window.Android && Android.phoneName && Android.phoneName()) || "";
  } catch (e) {}
  return (
    '<label class="field"><span>' +
    TH("book.phoneName") +
    '</span><input id="book-name" maxlength="40" autocomplete="off" value="' +
    esc(String(name).slice(0, 40)) +
    '"></label>'
  );
}
/* Join: the camera's picture, or the code typed */
function bookJoinShow(typed, why) {
  const name = $("#book-name") ? /** @type {HTMLInputElement} */ ($("#book-name")).value : null;
  bookScanStop();
  bookDialog(
    T("book.joinT"),
    bookNameField() +
      (typed
        ? (why ? '<p class="dlg-x">' + esc(why) + "</p>" : "") +
          '<label class="field"><span>' +
          TH("book.code") +
          '</span><input id="book-code" autocomplete="off" spellcheck="false" autocapitalize="off"></label>'
        : '<p class="dlg-x">' +
          TH("book.point") +
          '</p><video id="book-video" style="width:100%;border-radius:8px;background:#000"></video>'),
    bookBtn("book-scan-close", T("common.cancel")) +
      (typed ? bookBtn("book-join-code", T("book.joinOk")) : bookBtn("book-type", T("book.typeInstead")))
  );
  if (name != null) /** @type {HTMLInputElement} */ ($("#book-name")).value = name;
  if (typed) return;
  bookScan(
    /** @type {HTMLVideoElement} */ ($("#book-video")),
    code => {
      const who = bookTyped();
      closePop();
      snack(T("book.found", { name: code.name || T("book.phone") }));
      BOOK_FOLDER_FOR = { join: code, name: who };
      Android.pickBookFolder();
    },
    () => $("#book-video") && bookJoinShow(true, T("book.noCamera"))
  );
}
/* the section's buttons (events.js) */
function bookAct(act) {
  if (act === "book-share")
    bookDialog(
      T("book.shareT"),
      '<p class="dlg-x">' + TH("book.shareBody") + "</p>" + bookNameField(),
      bookBtn("pd-close", T("common.cancel")) + bookBtn("book-make", T("book.pickFolder"))
    );
  else if (act === "book-join-ask") bookJoinShow(false);
  else if (act === "book-type") bookJoinShow(true);
  else if (act === "book-start") {
    bookStart(S, { book: bookNewId(), dev: bookNewId(), name: bookTyped() });
    commit();
    snack("Shared. Save your file and send it to the other phone");
  } else if (act === "book-make") {
    BOOK_FOLDER_FOR = { make: bookTyped() };
    closePop();
    Android.pickBookFolder();
  } else if (act === "book-join-code") {
    const el = /** @type {HTMLInputElement} */ ($("#book-code")),
      code = bookCodeRead(el && el.value);
    if (!code) return snack(T("book.badCode"));
    BOOK_FOLDER_FOR = { join: code, name: bookTyped() };
    closePop();
    Android.pickBookFolder();
  } else if (act === "book-again") {
    BOOK_FOLDER_FOR = { again: true };
    Android.pickBookFolder();
  } else if (act === "book-show" || act === "book-hide") {
    BOOK_SHOW = act === "book-show";
    render();
    bookQrRedraw();
  } else if (act === "book-scan-close") {
    bookScanStop();
    closePop();
  } else if (act === "book-copy") {
    try {
      navigator.clipboard.writeText(bookCode(S.sync, S.sync.name));
      snack(T("book.copied"));
    } catch (e) {}
  } else if (act === "book-now") {
    bookWriteNow();
    bookPoll();
    snack(T("book.syncing"));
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
    askDialog(T("book.leaveQ"), T("book.leaveBody"), T("book.leave"), () => {
      const keyed = !!S.sync.key;
      delete S.sync;
      BOOK_SHOW = false;
      BOOK_LAST = "";
      BOOK_ERR = "";
      BOOK_SEEN.clear();
      if (keyed && window.Android && Android.bookForget) Android.bookForget();
      commit();
      snack(T("book.left"));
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
/* this phone's name as typed */
function bookTyped() {
  const el = /** @type {HTMLInputElement} */ ($("#pop #book-name") || $("#book-hand-name"));
  return ((el && el.value) || "").trim().slice(0, 40) || T("book.phone");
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
    BOOK_ERR = "";
    snack(T("book.folderOk"));
    render();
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
  snack(T("book.shared"));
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
      if (!names.includes(BOOK_FILE)) return fail(T("book.noBook"));
      BOOK_CB.read = async r => {
        const book = r[BOOK_FILE];
        if (!book || !(await bookBookOk(book.text || "", code.book, code.key))) return fail(T("book.otherBook"));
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
      V.screen = "home";
      render();
      snack(T("book.joined"));
    },
    empty = !S.accounts.length && !S.txns.length && !S.loans.length && !S.assets.length;
  if (empty) return join();
  askDialog(
    T("book.replaceQ"),
    T("book.replaceBody", { name: code.name || T("book.phone") }),
    T("book.replaceOk"),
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
