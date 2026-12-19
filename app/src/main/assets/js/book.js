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
/* Settings → Shared notebook (test) */
function bookTestHtml() {
  const y = S.sync,
    btn = (act, t) => '<button class="btn tonal" data-act="' + act + '">' + t + '</button><div class="gap"></div>';
  if (!y)
    return (
      '<div class="gap"></div><div class="card"><h3>Shared notebook (test)</h3>' +
      '<p class="muted small" style="margin:0">Test builds only. Pass files by hand to try the merge on two phones.</p>' +
      '<div class="gap"></div><label class="small muted" for="book-name">This phone’s name</label>' +
      '<input id="book-name" class="field" maxlength="40" value="Phone">' +
      '<div class="gap"></div>' +
      btn("book-start", "Share this notebook") +
      btn("book-join", "Join from a file") +
      "</div>"
    );
  const members = Object.keys(y.members)
    .map(d => esc(y.members[d].name || d) + (d === y.dev ? " (this phone)" : ""))
    .join(", ");
  return (
    '<div class="gap"></div><div class="card"><h3>Shared notebook (test)</h3>' +
    '<p class="muted small" style="margin:0">Notebook ' +
    esc(y.book) +
    "<br>Phones: " +
    members +
    '</p><div class="gap"></div>' +
    btn("book-send", "Save my file") +
    btn("book-merge", "Merge a file") +
    btn("book-leave", "Leave") +
    "</div>"
  );
}
/* the panel's buttons (events.js) */
function bookAct(act) {
  if (act === "book-start") {
    const el = /** @type {HTMLInputElement} */ ($("#book-name")),
      name = ((el && el.value) || "").trim().slice(0, 40) || "Phone";
    bookStart(S, { book: newId().replace(/[^A-Za-z0-9]/g, ""), dev: newId().replace(/[^A-Za-z0-9]/g, ""), name });
    commit();
    snack("Shared. Save your file and send it to the other phone");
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
      delete S.sync;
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
  const el = /** @type {HTMLInputElement} */ ($("#book-name")),
    name = ((el && el.value) || "").trim().slice(0, 40) || "Phone",
    join = () => bookApply(bookJoin(S, { book: r.book, dev: newId().replace(/[^A-Za-z0-9]/g, ""), name }, [r])),
    empty = !S.accounts.length && !S.txns.length && !S.loans.length && !S.assets.length;
  if (empty) return join();
  askDialog(
    "Join “" + (r.name || r.book) + "”?",
    "This phone’s notebook will be replaced. A backup is saved first.",
    "Save backup and join",
    () => saveBackup(join)
  );
}
