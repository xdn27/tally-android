// A shared notebook's test panel (docs/specs/sync.md §11, step 3; js/book.js): Settings of a test build ("-dev" in its
// version) shows "Shared notebook by hand (test)", a release doesn't. Share this notebook makes it shared under the name typed;
// Save my file saves this phone's state through Android's save dialog; Merge a file reads another phone's file through
// the restore picker and says what came; an Undo still on screen goes before a merge (spec §10, 12), so the other
// phone's entries stay; another notebook's file or this phone's own is refused; Leave keeps the notebook, unshared;
// Join from a file saves a backup first when there is data here, and joins only once it is saved.
const { chromium, appUrl, launchOptions } = require("./harness");
let fails = 0;
const ok = (c, m) => {
  console.log((c ? "PASS " : "FAIL ") + m);
  if (!c) fails++;
};

(async () => {
  const browser = await chromium.launch(launchOptions);
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, locale: "en-US" });
  await ctx.addInitScript(() => {
    const W = /** @type {any} */ (window);
    W.SAVED = [];
    W.NEXT_FILE = null;
    W.VERSION = "1.5.8-dev.12";
    W.Android = {
      getColors: () => null,
      setBars() {},
      setWidget() {},
      setReminders() {},
      getVersion: () => W.VERSION,
      saveFile(name, mime, text) {
        W.SAVED.push({ name, text });
      },
      pickRestoreFile() {
        setTimeout(() => W.tallyRestore(W.NEXT_FILE, null), 0);
      },
    };
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(appUrl);
  await page.waitForTimeout(300);
  const tap = async sel => {
    await page.click(sel);
    await page.waitForTimeout(250);
  };
  const snackText = () => page.evaluate(() => ($("#snack") ? $("#snack").textContent : ""));
  const settings = () =>
    page.evaluate(() => {
      closeSheet();
      closePop();
      V.screen = "settings";
      render();
    });
  await page.evaluate(() => {
    S = migrate({
      v: 8,
      settings: { cur: "USD", lastCheck: "2026-06-17", week: 1, clock: "24" },
      accounts: [{ id: "c", name: "Cash", type: "cash", currency: "USD", opening: 100, archived: false }],
      txns: [{ id: "a1", ts: 1, date: "2026-06-16", type: "expense", amount: 10, account: "c", note: "", cat: "food" }],
      loans: [],
      assets: [],
    });
    commit();
  });

  // ---- shown in a test build only
  await settings();
  ok(await page.isVisible("text=Shared notebook by hand (test)"), "a test build's Settings show the test panel");
  await page.evaluate(() => {
    /** @type {any} */ (window).VERSION = "1.5.8";
  });
  await settings();
  ok(!(await page.isVisible("text=Shared notebook by hand (test)")), "a release's Settings don't");
  await page.evaluate(() => {
    /** @type {any} */ (window).VERSION = "1.5.8-dev";
  });
  await settings();

  // ---- share
  await page.fill("#book-hand-name", "Ayah");
  await tap('[data-act="book-start"]');
  let r = await page.evaluate(() => ({ name: S.sync && S.sync.name, ver: !!(S.sync && S.sync.ver["txns:a1"]) }));
  ok(r.name === "Ayah" && r.ver, "Share this notebook: shared under the name typed, every entry with a version");
  ok(await page.isVisible("text=Ayah (this phone)"), "the panel lists this phone");

  // ---- save my file
  await tap('[data-act="book-send"]');
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window),
      f = W.SAVED[W.SAVED.length - 1],
      o = JSON.parse(f.text);
    return { name: f.name, state: o.tally === "state" && o.book === S.sync.book && o.lists.txns.length === 1 };
  });
  ok(r.name === "tally-share-Ayah.json" && r.state, "Save my file: this phone's state, named after the phone");

  // ---- another phone: joins from that file, writes, saves its file
  await page.evaluate(() => {
    const W = /** @type {any} */ (window),
      mine = JSON.parse(W.SAVED[W.SAVED.length - 1].text),
      b = bookJoin(migrate({}), { book: mine.book, dev: "IBU", name: "Ibu" }, [bookIn(mine, mine.book)]).s;
    b.txns.push({
      id: "b1",
      ts: Date.now(),
      date: "2026-06-17",
      type: "expense",
      amount: 7,
      account: "c",
      note: "",
      cat: "food",
    });
    b.txns.push({
      id: "b2",
      ts: Date.now(),
      date: "2026-06-17",
      type: "expense",
      amount: 3,
      account: "c",
      note: "",
      cat: "food",
    });
    bookStamp(b);
    W.NEXT_FILE = JSON.stringify(bookOut(b));
  });

  // ---- 12 · an Undo on screen, then a merge
  await page.evaluate(() =>
    withUndo("Deleted", () => {
      S.txns = S.txns.filter(t => t.id !== "a1");
    })
  );
  ok(await page.isVisible('#snack [data-act="undo"]'), "12: a change shows Undo");
  await settings();
  await tap('[data-act="book-merge"]');
  r = await page.evaluate(() => ({
    ids: S.txns
      .map(t => t.id)
      .sort()
      .join(),
    cash: balances().c,
    undo: !!$('#snack [data-act="undo"]'),
  }));
  ok(r.ids === "b1,b2" && r.cash === 90, "Merge a file: Ibu's entries are in, the balance counts them");
  ok((await snackText()).includes("2 new entries from Ibu"), "Merge a file: the message says what came from whom");
  ok(!r.undo, "12: the Undo from before the merge is gone, so it can't take Ibu's entries out");
  ok(await page.isVisible("text=Ibu"), "the panel lists the other phone");

  // ---- the same file again, this phone's own, another notebook's
  await tap('[data-act="book-merge"]');
  ok((await snackText()).includes("Already up to date"), "the same file again: Already up to date");
  await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    W.NEXT_FILE = W.SAVED[W.SAVED.length - 1].text;
  });
  await tap('[data-act="book-merge"]');
  ok((await snackText()).includes("this phone’s own file"), "this phone's own file is refused");
  await page.evaluate(() => {
    const W = /** @type {any} */ (window),
      o = JSON.parse(W.NEXT_FILE);
    o.book = "OTHER";
    W.OTHER = JSON.stringify({ ...o, dev: "ZED" });
    W.NEXT_FILE = W.OTHER;
  });
  const before = await page.evaluate(() => S.txns.length);
  await tap('[data-act="book-merge"]');
  ok(
    (await snackText()).includes("isn’t a file of this shared notebook") &&
      (await page.evaluate(() => S.txns.length)) === before,
    "another notebook's file is refused and changes nothing"
  );

  // ---- leave
  await tap('[data-act="book-leave"]');
  await tap('[data-act="ask-ok"]');
  r = await page.evaluate(() => ({ shared: !!S.sync, n: S.txns.length }));
  ok(!r.shared && r.n === 2, "Leave: the notebook stays, no longer shared");
  ok(await page.isVisible('[data-act="book-join"]'), "Leave: the panel offers Share and Join again");

  // ---- join, with data here: a backup first
  await page.evaluate(() => {
    const W = /** @type {any} */ (window),
      o = JSON.parse(W.OTHER);
    W.NEXT_FILE = JSON.stringify({ ...o, name: "Kakak" });
  });
  const saved0 = await page.evaluate(() => /** @type {any} */ (window).SAVED.length);
  await page.fill("#book-hand-name", "Ayah again");
  await tap('[data-act="book-join"]');
  ok(await page.isVisible("text=Join “Kakak”?"), "Join from a file: asks first, naming the notebook's phone");
  await tap('[data-act="ask-ok"]');
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    return { asked: W.SAVED.length, last: (W.SAVED[W.SAVED.length - 1] || {}).name, shared: !!S.sync };
  });
  ok(r.asked === saved0 + 1 && /^tally-backup-/.test(r.last), "Join: a backup is saved first");
  ok(!r.shared, "Join: nothing changes until the backup is saved");
  await page.evaluate(() => /** @type {any} */ (window).tallySaved(true));
  await page.waitForTimeout(250);
  r = await page.evaluate(() => ({
    book: S.sync && S.sync.book,
    name: S.sync && S.sync.name,
    ids: S.txns
      .map(t => t.id)
      .sort()
      .join(),
    backup: !("sync" in JSON.parse(/** @type {any} */ (window).SAVED.slice(-1)[0].text)),
  }));
  ok(r.book === "OTHER" && r.name === "Ayah again", "Join: once saved, this phone is in the other notebook");
  ok(r.ids === "a1", "Join: it holds that notebook's entries, and only those");
  ok(r.backup, "the backup saved before joining holds no sync data");

  ok(!errors.length, "no page errors" + (errors.length ? ": " + errors.join(" | ") : ""));
  await browser.close();
  process.exit(fails ? 1 : 0);
})();
