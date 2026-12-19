// A shared notebook in a folder (docs/specs/sync.md §6–§7; js/bookfile.js, js/book.js): two phones, each its own
// browser context with its own storage, share one folder kept here in Node (what BookFolder.java does on a phone).
// Ayah makes the notebook: the folder gets tally-book.json and his phone's file, sealed (no amount or name in the
// clear). Ibu joins with the code: a backup of her own notebook first, then his. What each writes reaches the other
// at the next look (bookPoll), not while a sheet is open, and a phone that has nothing new writes nothing. A file
// sealed with another key is left alone. Leave forgets the folder.
const { chromium, appUrl, launchOptions } = require("./harness");
let fails = 0;
const ok = (c, m) => {
  console.log((c ? "PASS " : "FAIL ") + m);
  if (!c) fails++;
};

(async () => {
  const browser = await chromium.launch(launchOptions);
  const folder = new Map(); // name -> {text, modified}
  let tick = 1;
  const errors = [];
  const phone = async () => {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, locale: "en-US" });
    await ctx.exposeBinding("folderOp", (src, op, a, b) => {
      if (op === "write") {
        folder.set(a, { text: b, modified: tick++ });
        return true;
      }
      if (op === "list") return [...folder].map(([name, f]) => ({ name, modified: f.modified, size: f.text.length }));
      const out = {};
      JSON.parse(a).forEach(n => (out[n] = folder.has(n) ? { text: folder.get(n).text } : { error: "read_failed" }));
      return out;
    });
    await ctx.addInitScript(() => {
      const W = /** @type {any} */ (window);
      W.SAVED = [];
      W.WRITES = [];
      W.FORGOT = 0;
      W.Android = {
        getColors: () => null,
        setBars() {},
        setWidget() {},
        setReminders() {},
        getVersion: () => "1.5.8-dev",
        saveFile(name, mime, text) {
          W.SAVED.push({ name, text });
        },
        pickBookFolder() {
          setTimeout(() => W.tallyBookFolder(""), 0);
        },
        phoneName: () => "Pixel 8",
        bookStatus: () => JSON.stringify({ folder: true, usable: W.USABLE !== false }),
        bookForget() {
          W.FORGOT++;
        },
        bookWrite(name, text) {
          W.WRITES.push(name);
          W.folderOp("write", name, text).then(() => W.tallyBookWrote(name, ""));
        },
        bookList() {
          W.folderOp("list").then(files => W.tallyBookList({ files }));
        },
        bookRead(names) {
          W.folderOp("read", names).then(r => W.tallyBookRead(r));
        },
      };
    });
    const page = await ctx.newPage();
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(appUrl);
    await page.waitForTimeout(300);
    return page;
  };
  const settings = p =>
    p.evaluate(() => {
      closeSheet();
      closePop();
      V.screen = "settings";
      render();
    });
  const seed = (p, accounts, txns) =>
    p.evaluate(
      ([accounts, txns]) => {
        S = migrate({ v: 8, settings: { cur: "USD", lastCheck: "2026-06-17" }, accounts, txns, loans: [], assets: [] });
        commit();
      },
      [accounts, txns]
    );
  const tap = async (p, sel) => {
    await p.click(sel);
    await p.waitForTimeout(300);
  };
  const ex = (id, amount, account) => ({
    id,
    ts: Date.now(),
    date: "2026-06-17",
    type: "expense",
    amount,
    account,
    note: "",
    cat: "food",
  });
  const snackText = p => p.evaluate(() => $("#snack").textContent);

  // ---- Ayah makes the notebook
  const A = await phone();
  await seed(A, [{ id: "c", name: "Cash", type: "cash", currency: "USD", opening: 100 }], [ex("a1", 10, "c")]);
  await settings(A);
  ok(await A.isVisible("text=Shared notebook"), "Settings has a Shared notebook section");
  await tap(A, '[data-act="book-share"]');
  ok(await A.isVisible("text=Anyone with this notebook’s QR can read and change it."), "Share: says who can open it");
  ok((await A.inputValue("#book-name")) === "Pixel 8", "…and suggests the phone's own name");
  await A.fill("#book-name", "Ayah");
  await tap(A, '[data-act="book-make"]');
  await A.waitForTimeout(300);
  let r = await A.evaluate(() => ({
    key: !!(S.sync && S.sync.key),
    dev: S.sync && S.sync.dev,
    name: S.sync && S.sync.name,
  }));
  ok(r.key && r.name === "Ayah", "Make: the notebook is shared, with a key, under the name typed");
  const devA = r.dev;
  ok(
    folder.has("tally-book.json") && folder.has("tally-" + devA + ".json"),
    "Make: the folder gets the notebook's file and Ayah's"
  );
  const sealed = folder.get("tally-" + devA + ".json").text;
  ok(
    !/"lists"|"Cash"/.test(sealed) && JSON.parse(sealed).tally === "member",
    "Ayah's file is sealed: nothing in it reads in the clear"
  );
  ok(!/Cash/.test(folder.get("tally-book.json").text), "the notebook's file holds no data either");

  await tap(A, '[data-act="book-show"]');
  const code = await A.textContent("#book-code-text");
  ok(
    /^tally1:[A-Za-z0-9]+:[A-Za-z0-9_-]{43}:Ayah$/.test(code.trim()),
    "Show code: the code with the notebook, its key and the name"
  );

  // ---- Ibu joins with the code
  const B = await phone();
  await seed(B, [{ id: "x", name: "Old wallet", type: "cash", currency: "USD", opening: 5 }], []);
  await settings(B);
  await tap(B, '[data-act="book-join-ask"]');
  await B.waitForSelector("#book-code"); // no camera here: the code is asked for at once
  ok(await B.isVisible("text=The camera didn’t open."), "Join with no camera: says so and asks for the code");
  await B.fill("#book-name", "Ibu");
  await B.fill("#book-code", "tally1:nothing");
  await tap(B, '[data-act="book-join-code"]');
  ok((await snackText(B)).includes("isn’t a shared notebook’s code"), "Join: a code that isn't one is refused");
  await B.fill("#book-code", code.trim());
  await tap(B, '[data-act="book-join-code"]');
  await B.waitForTimeout(300);
  ok(
    await B.isVisible("text=Replace this phone’s notebook?"),
    "Join: asks first, as her phone has a notebook of its own"
  );
  await tap(B, '[data-act="ask-ok"]');
  ok(
    await B.evaluate(() => /^tally-backup-/.test(/** @type {any} */ (window).SAVED.slice(-1)[0].name)),
    "Join: her notebook is saved as a backup first"
  );
  await B.evaluate(() => /** @type {any} */ (window).tallySaved(true));
  await B.waitForTimeout(400);
  r = await B.evaluate(() => ({
    book: S.sync && S.sync.book,
    key: S.sync && S.sync.key,
    accs: S.accounts.map(a => a.name).join(),
    cash: balances().c,
  }));
  const bookA = await A.evaluate(() => S.sync.book);
  ok(r.book === bookA && r.accs === "Cash" && r.cash === 90, "Join: once saved, Ibu's phone holds Ayah's notebook");
  const devB = await B.evaluate(() => S.sync.dev);
  await B.evaluate(() => bookWriteNow());
  await B.waitForTimeout(300);
  ok(folder.has("tally-" + devB + ".json"), "Join: her phone writes its own file");

  // ---- Ibu writes; Ayah sees it at the next look
  await B.evaluate(
    e => {
      S.txns.push(e);
      save();
      bookWriteNow();
    },
    ex("b1", 25, "c")
  );
  await B.waitForTimeout(300);
  await A.evaluate(() => {
    bookPoll();
  });
  await A.waitForTimeout(600);
  r = await A.evaluate(() => ({
    ids: S.txns
      .map(t => t.id)
      .sort()
      .join(),
    cash: balances().c,
  }));
  ok(r.ids === "a1,b1" && r.cash === 65, "Ayah's phone gets Ibu's entry at its next look");
  ok((await snackText(A)).includes("1 new entry from Ibu"), "…and says so");

  // ---- not while a sheet is open
  await B.evaluate(
    e => {
      S.txns.push(e);
      save();
      bookWriteNow();
    },
    ex("b2", 5, "c")
  );
  await B.waitForTimeout(300);
  await A.evaluate(() => {
    $("#sheet").innerHTML = '<div class="sheet">open</div>';
    bookPoll();
  });
  await A.waitForTimeout(600);
  ok(!(await A.evaluate(() => S.txns.some(t => t.id === "b2"))), "a sheet is open: nothing is merged under it");
  await A.evaluate(() => ($("#sheet").innerHTML = ""));
  await A.waitForTimeout(1800);
  ok(await A.evaluate(() => S.txns.some(t => t.id === "b2")), "…and it comes once the sheet closes");

  // ---- phones that agree stop writing
  await A.evaluate(() => bookWriteNow());
  await B.evaluate(() => bookPoll());
  await B.waitForTimeout(600);
  const writes = await Promise.all([A, B].map(p => p.evaluate(() => /** @type {any} */ (window).WRITES.length)));
  await A.evaluate(() => {
    bookPoll();
    bookWriteNow();
  });
  await B.evaluate(() => {
    bookPoll();
    bookWriteNow();
  });
  await A.waitForTimeout(600);
  const after = await Promise.all([A, B].map(p => p.evaluate(() => /** @type {any} */ (window).WRITES.length)));
  ok(after.join() === writes.join(), "once both phones agree, looking again writes nothing");

  // ---- a file sealed with another key
  await A.evaluate(async () => {
    const other = bookNewKey(),
      c = await bookSeal(other, S.sync.book, "ZED", JSON.stringify({ ...bookOut(S), dev: "ZED", name: "Stranger" }));
    Android.bookWrite(
      "tally-ZED.json",
      JSON.stringify({ tally: "member", format: 1, book: S.sync.book, dev: "ZED", ...c })
    );
  });
  await B.waitForTimeout(200);
  const before = await B.evaluate(() => bookText([S.txns, S.sync.members]));
  await B.evaluate(() => bookPoll());
  await B.waitForTimeout(600);
  ok(
    (await B.evaluate(() => bookText([S.txns, S.sync.members]))) === before,
    "a file sealed with another key is left alone"
  );

  // ---- Settings: the phones, and a folder that can't be reached
  await settings(B);
  const phones = await B.$$eval(".book-phone", els => els.map(e => e.textContent));
  ok(
    phones.length === 2 &&
      /^Ibu · this phone/.test(phones[0]) &&
      /^Ayah/.test(phones[1]) &&
      /Last change: Today/.test(phones[1]),
    "Settings lists the phones, this one first, each with its last change"
  );
  ok(!(await B.isVisible("#book-lost")), "a folder that's there says nothing");
  await B.evaluate(() => {
    /** @type {any} */ (window).USABLE = false;
  });
  await settings(B);
  ok(
    (await B.isVisible("text=Tally can’t reach the shared folder.")) && (await B.isVisible('[data-act="book-again"]')),
    "a folder that's gone: says so, with Pick the folder again"
  );
  await B.evaluate(() => {
    /** @type {any} */ (window).USABLE = true;
  });
  await tap(B, '[data-act="book-again"]');
  ok(
    (await snackText(B)).includes("Folder ready") && !(await B.isVisible("#book-lost")),
    "…and picked again, it's ready"
  );

  // ---- leave
  await settings(B);
  await tap(B, '[data-act="book-leave"]');
  await tap(B, '[data-act="ask-ok"]');
  r = await B.evaluate(() => ({ shared: !!S.sync, forgot: /** @type {any} */ (window).FORGOT, n: S.txns.length }));
  ok(!r.shared && r.forgot === 1 && r.n === 3, "Leave: the notebook stays, unshared, and the folder is forgotten");

  ok(!errors.length, "no page errors" + (errors.length ? ": " + errors.join(" | ") : ""));
  await browser.close();
  process.exit(fails ? 1 : 0);
})();
