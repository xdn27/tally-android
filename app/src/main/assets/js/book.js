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
/* the shell can swap a shared notebook over Wi-Fi (an older shell, or a browser, cannot: the section isn't shown) */
const canBook = () => bookBridge();
/* what the picked file is for: "join" or "merge" (onRestorePicked hands it to bookPicked), null for a restore */
let BOOK_PICK = null;

/* a phone's name, as the notebook knows it */
const bookWho = (y, d) => (y.members[d] && y.members[d].name) || T("book.phone");
/* the phone that first wrote entry t (spec §7.3), once the notebook has two phones or more; else "" */
function bookBy(t) {
  const y = S.sync,
    v = y && Object.keys(y.members).length > 1 && y.ver["txns:" + t.id];
  return v ? v[1] : "";
}
/* an opened entry's "Written by Ibu", under its buttons */
function bookByLine(t) {
  const by = t && bookBy(t);
  return by
    ? '<p class="muted small" id="tx-by" style="text-align:center;margin:12px 0 0">' +
        TH("book.by", { name: bookWho(S.sync, by) }) +
        "</p>"
    : "";
}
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
  const off = !bookNet().wifi,
    h = reminderHealth(),
    held = !!h && h.battery === false, // the phone may hold the quarter-hour meetings (§6.4) while Tally is closed
    phones = Object.keys(y.members)
      .filter(d => !y.members[d].out)
      .sort((p, q) => (p === y.dev ? -1 : q === y.dev ? 1 : bookWho(y, p).localeCompare(bookWho(y, q))))
      .map(
        d =>
          '<div class="book-phone' +
          (d === y.dev ? "" : " rm") +
          '"><b>' +
          esc(bookWho(y, d)) +
          "</b>" +
          (d === y.dev ? ' <span class="muted">· ' + TH("book.thisPhone") + "</span>" : "") +
          '<div class="muted small">' +
          esc(y.members[d].seen ? T("book.changed", { when: bookWhen(y.members[d].seen) }) : T("book.notYet")) +
          "</div>" +
          (d === y.dev
            ? ""
            : '<button class="btn text book-rm" data-act="book-remove" data-v="' +
              esc(d) +
              '" aria-label="' +
              TH("book.removeQ", { name: bookWho(y, d) }) +
              '">' +
              TH("book.remove") +
              "</button>") +
          "</div>"
      )
      .join("");
  const moved = BOOK_REKEY && y.members[BOOK_REKEY];
  return (
    (moved
      ? '<div class="card" id="book-rekey"><p style="margin:0">' +
        TH("book.rekeyQ", { name: bookWho(y, BOOK_REKEY) }) +
        '</p><div class="gap"></div><button class="btn" data-act="book-rekey">' +
        TH("book.rekeyScan") +
        '</button></div><div class="gap"></div>'
      : "") +
    '<div class="card"><h3>' +
    TH("book.phones") +
    "</h3>" +
    phones +
    "</div>" +
    '<div class="gap"></div>' +
    (off ? '<p class="small" style="margin:0 4px 12px" id="book-off">' + TH("book.noWifi") + "</p>" : "") +
    (held
      ? '<div class="setrow" id="book-held"><span class="mid"><div>' +
        TH("book.closed") +
        '</div><div class="s">' +
        TH("book.closedWhy") +
        '</div></span><button class="btn tonal" data-act="rem-fix" data-v="battery">' +
        TH("perms.allow") +
        '</button></div><div class="gap"></div>'
      : "") +
    (BOOK_SHOW
      ? '<div class="card" id="book-add"><h3>' +
        TH("book.add") +
        '</h3><p class="muted small" style="margin:0">' +
        TH("book.warn") +
        '</p><div class="gap"></div><div id="book-qr" style="max-width:280px;margin:0 auto"></div>' +
        '<p class="vh" id="book-code-text">' +
        esc(bookCodeNow()) +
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
    T(S.sync ? "book.rekeyScan" : "book.joinT"),
    (S.sync ? "" : bookNameField()) + // scanning a changed code again (§7.4): this phone keeps its name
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
  if (name != null && $("#book-name")) /** @type {HTMLInputElement} */ ($("#book-name")).value = name;
  if (typed) return;
  bookScan(
    /** @type {HTMLVideoElement} */ ($("#book-video")),
    code => bookJoinWait(code, bookTyped()),
    () => $("#book-video") && bookJoinShow(true, T("book.noCamera"))
  );
}
/* the section's buttons (events.js); v: the phone, for Remove */
function bookAct(act, v) {
  if (act === "book-share")
    bookDialog(
      T("book.shareT"),
      '<p class="dlg-x">' + TH("book.shareBody") + "</p>" + bookNameField(),
      bookBtn("pd-close", T("common.cancel")) + bookBtn("book-make", T("book.shareOk"))
    );
  else if (act === "book-join-ask" || act === "book-rekey") bookJoinShow(false);
  else if (act === "book-remove") bookRemove(v);
  else if (act === "book-type") bookJoinShow(true);
  else if (act === "book-start") {
    bookStart(S, { book: bookNewId(), dev: bookNewId(), name: bookTyped() });
    commit();
    snack("Shared. Save your file and send it to the other phone");
  } else if (act === "book-make") {
    const name = bookTyped();
    closePop();
    bookMakeIn(name);
  } else if (act === "book-join-code") {
    const el = /** @type {HTMLInputElement} */ ($("#book-code")),
      code = bookCodeRead(el && el.value);
    if (!code) return snack(T("book.badCode"));
    bookJoinWait(code, bookTyped());
  } else if (act === "book-join-retry") {
    if (BOOK_JOIN) bookJoinWait(BOOK_JOIN.code, BOOK_JOIN.name, BOOK_JOIN.dev);
  } else if (act === "book-join-cancel") bookJoinEnd(true);
  else if (act === "book-show" || act === "book-hide") {
    BOOK_SHOW = act === "book-show";
    render();
    bookQrRedraw();
  } else if (act === "book-scan-close") {
    bookScanStop();
    closePop();
  } else if (act === "book-copy") {
    try {
      navigator.clipboard.writeText(bookCodeNow());
      snack(T("book.copied"));
    } catch (e) {}
  } else if (act === "book-now") {
    bookUp();
    snack(T(bookNet().wifi ? "book.syncing" : "book.noWifi"));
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
      bookDrop();
      commit();
      snack(T("book.left"));
    });
}
/* this phone out of the shared notebook (Leave; Delete all data, backup.js): its copy stays a notebook of its own, and
   the shell stops swapping and forgets the notebook, its last state and the other phones */
function bookDrop() {
  if (!S.sync) return;
  const keyed = !!S.sync.key;
  delete S.sync;
  BOOK_SHOW = false;
  BOOK_LAST = "";
  BOOK_SEEN.clear();
  BOOK_WAIT = [];
  BOOK_REKEY = "";
  if (keyed && bookBridge()) Android.lanStop(true);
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

/* ---- making and joining over the Wi-Fi (spec §7.1, §7.2) ---- */
/* a new id of letters and digits (a notebook's, a phone's) */
const bookNewId = () => (newId() + newId()).replace(/[^A-Za-z0-9]/g, "").slice(0, 16);
/* The code another phone joins with (the QR's text, §8): "tally1:<notebook>:<key>:<name>", then this phone's address
   on the Wi-Fi when it has one (":<IPv4>:<port>"), so the joining phone reaches it without discovery */
const bookCode = (y, name) => "tally1:" + y.book + ":" + y.key + ":" + encodeURIComponent(name || "");
function bookCodeNow() {
  const n = bookNet();
  return bookCode(S.sync, S.sync.name) + (n.wifi && n.ip && n.port ? ":" + n.ip + ":" + n.port : "");
}
/* a code's parts, or null */
function bookCodeRead(t) {
  const m = /^tally1:([A-Za-z0-9]{1,32}):([A-Za-z0-9_-]{43}):([^:]*)(?::(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5}))?$/.exec(
    String(t || "").trim()
  );
  if (!m) return null;
  let name = "";
  try {
    name = decodeURIComponent(m[3]).slice(0, 40);
  } catch (e) {}
  return { book: m[1], key: m[2], name, host: m[4] || "", port: m[5] ? +m[5] : 0 };
}
/* this phone's name as typed */
function bookTyped() {
  const el = /** @type {HTMLInputElement} */ ($("#pop #book-name") || $("#book-hand-name"));
  return ((el && el.value) || "").trim().slice(0, 40) || T("book.phone");
}
/* Make: this notebook becomes the shared one; its QR shows at once, for the next phone (§7.1) */
async function bookMakeIn(name) {
  if (S.sync) return;
  bookStart(S, { book: bookNewId(), dev: bookNewId(), name, key: bookNewKey() });
  commit();
  await bookUp();
  BOOK_SHOW = true;
  render();
  bookQrRedraw();
  snack(T("book.shared"));
}
/* the join waiting for the showing phone: {code, name, dev}; how long before it says the phone can't be reached */
let BOOK_JOIN = /** @type {any} */ (null),
  BOOK_JOIN_T = 0,
  BOOK_JOIN_MS = 20000;
/* Join (§7.2): reaches the phone that showed the code (its address in the code, else discovery) and waits for its
   notebook, which must open with the code's key; then asks, and saves a backup first when this phone has data */
async function bookJoinWait(code, name, dev) {
  if (S.sync) return bookRekey(code);
  bookScanStop();
  dev = dev || bookNewId();
  BOOK_JOIN = { code, name, dev };
  const who = code.name || T("book.phone"),
    y = { book: code.book, key: code.key, dev: "" };
  bookDialog(
    T("book.joinT"),
    '<p class="dlg-x">' + esc(T("book.connecting", { name: who })) + "</p>",
    bookBtn("book-join-cancel", T("common.cancel"))
  );
  BOOK_CB = async text => {
    const st = await bookMemberRead(text, y);
    if (!st || !BOOK_JOIN) return;
    bookJoinEnd(false);
    bookJoinAsk(code, name, dev, [st]);
  };
  try {
    Android.lanStart(await bookTag(code.key), dev, code.book);
    if (code.host) Android.lanReach(code.host, code.port);
    Android.lanSync();
  } catch (e) {}
  clearTimeout(BOOK_JOIN_T);
  BOOK_JOIN_T = setTimeout(() => {
    if (!BOOK_JOIN) return;
    bookDialog(
      T("book.joinT"),
      '<p class="dlg-x" id="book-unreached">' + esc(T("book.cantReach", { name: who })) + "</p>",
      bookBtn("book-join-cancel", T("common.cancel")) + bookBtn("book-join-retry", T("book.tryAgain"))
    );
  }, BOOK_JOIN_MS);
}
/* Remove a phone (§7.4): there is no server to shut it out, so the notebook gets a new key, and the phones that stay
   scan its new QR; the removed one keeps what it had and gets nothing new. Marked out for good, on every phone. */
function bookRemove(dev) {
  const y = S.sync;
  if (!y || !y.key || !y.members[dev] || dev === y.dev) return;
  const name = bookWho(y, dev);
  askDialog(T("book.removeQ", { name }), T("book.removeBody", { name }), T("book.remove"), async () => {
    y.members[dev].out = 1;
    y.key = bookNewKey();
    BOOK_SEEN.clear();
    if (BOOK_REKEY === dev) BOOK_REKEY = "";
    commit();
    await bookUp();
    BOOK_SHOW = true;
    render();
    bookQrRedraw();
    snack(T("book.removed", { name }));
  });
}
/* the phone that changed the notebook's code, while this phone still has the old one (§7.4): Settings asks to scan */
let BOOK_REKEY = "";
function bookCodeChanged(dev) {
  if (BOOK_REKEY === dev) return;
  BOOK_REKEY = dev;
  if (V.screen === "settings" && !$("#sheet").innerHTML && !$("#pop").innerHTML) render();
  snack(T("book.rekeyQ", { name: bookWho(S.sync, dev) }));
}
/* the new code scanned: same notebook, new key; this phone keeps its notebook, its id and its name */
async function bookRekey(code) {
  bookScanStop();
  closePop();
  if (!S.sync || code.book !== S.sync.book) return snack(T("book.notThis"));
  S.sync.key = code.key;
  BOOK_REKEY = "";
  BOOK_SEEN.clear();
  commit();
  await bookUp();
  if (code.host) Android.lanReach(code.host, code.port);
  render();
  snack(T("book.rekeyed"));
}
/* the join's waiting over: arrived (stop false), or given up (stop true: the shell stops listening) */
function bookJoinEnd(stop) {
  BOOK_CB = null;
  BOOK_JOIN = null;
  clearTimeout(BOOK_JOIN_T);
  closePop();
  if (stop && !S.sync && bookBridge()) Android.lanStop(false);
}
function bookJoinAsk(code, name, dev, states) {
  const join = async () => {
      bookApply(bookJoin(S, { book: code.book, dev, name, key: code.key }, states));
      await bookUp();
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
    () => saveBackup(join),
    { no: () => !S.sync && bookBridge() && Android.lanStop(false) }
  );
}

/* ---- the QR (spec §8): drawn and scanned in the page, with libraries loaded only then (js/vendor/) ---- */
/* the code's QR, drawn again whenever Settings is drawn with it shown */
function bookQrRedraw() {
  const el = $("#book-qr");
  if (el && !el.innerHTML && S.sync && S.sync.key) bookQrDraw(el, bookCodeNow()).catch(() => {});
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
