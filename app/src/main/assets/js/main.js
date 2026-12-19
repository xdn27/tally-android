/*
 * main.js — Start-up. Runs last, after every other file has defined its part.
 */
"use strict";

loadState();
homePeriod();
applyTextScale();
readSys();
readLock();
applyTheme();
applyNativeActions();
render();
armMidnight();
syncReminders();
syncWidget();
syncBackup();
mirrorNow();
bookWriteSoon(); // a shared notebook: this phone's file, then what the others wrote (bookfile.js)
bookPoll();
if (unreadable)
  askDialog(
    T("data.unreadable.title"),
    unreadableKept ? T("data.unreadable.kept") : T("data.unreadable.notKept"),
    T("common.saveFile"),
    () => saveOut("tally-unreadable-" + today() + ".json", "application/json", unreadable),
    { cancel: T("common.notNow") }
  );
else if (!permsIntro()) backupNudge();
/* follow the phone's light/dark switch */
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  applyTheme();
  render();
});
/* hooks the Android shell (MainActivity.java) calls, installed last so they never run before the app is ready */
Object.assign(window, {
  tallyBack: goBack,
  tallyOpen: openFromNative,
  tallyResume: onAppResume,
  tallyTheme: onSystemTheme,
  tallySaved: onFileSaved,
  tallyFolder: onFolderPicked,
  tallyRestore: onRestorePicked,
  tallyAutoBackup: onAutoBackup,
  tallyBackedUp: onBackedUp,
  tallyPerms: onPerms,
  tallyPause: () => {
    flushMirror();
    bookFlush();
  },
  tallyBookFolder: onBookFolder,
  tallyBookList: onBookList,
  tallyBookRead: onBookRead,
  tallyBookWrote: onBookWrote,
  tallyLock: onLockState,
});
/* the page is drawn: the shell ends its launch screen (the logo). Called right away, not from requestAnimationFrame,
   which a still-hidden WebView may never run. */
try {
  if (window.Android && Android.ready) Android.ready();
} catch (e) {}
