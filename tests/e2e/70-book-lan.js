// A shared notebook over the home Wi-Fi (docs/specs/sync.md §6–§7; js/bookfile.js, js/book.js): phones, each its own
// browser context with its own storage, on one network kept here in Node (what LanSync.java does between phones: a
// phone that swaps sends its sealed state, or a hello while joining, and gets the other's back). Ayah shares his
// notebook: its QR shows at once, with his address. Ibu joins with the code: her phone reaches his, takes his
// notebook (a backup of hers first), and from then on what either writes reaches the other at the next swap, not while
// a sheet is open; phones that agree send nothing new. A state sealed with another key is left alone, a phone that
// can't be reached is said so, off Wi-Fi Settings says so, and Leave stops it.
const { chromium, appUrl, launchOptions } = require("./harness");
let fails = 0;
const ok = (c, m) => {
  console.log((c ? "PASS " : "FAIL ") + m);
  if (!c) fails++;
};

(async () => {
  const browser = await chromium.launch(launchOptions);
  const errors = [];
  /** the network: each phone's page, its address, what it listens for and what it answers with */
  const phones = [];
  const at = p => phones.find(x => x.page === p);
  const deliver = (to, text) => to.page.evaluate(t => window.tallyLanGot(t), text).catch(() => {});
  /** one swap, the way LanSync does it: from connects to to */
  const swap = async (from, to) => {
    if (!to.on || !from.on || to.book !== from.book || to === from) return;
    const sent = from.offer || JSON.stringify({ tally: "hello", book: from.book });
    if (from.offer) await deliver(to, sent);
    if (to.offer) await deliver(from, to.offer);
  };
  const phone = async n => {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, locale: "en-US" });
    const me = { n, ip: "192.168.1." + n, port: 53340, on: false, tag: "", dev: "", book: "", offer: "", offers: 0 };
    await ctx.exposeBinding("net", async (src, op, a, b, c) => {
      if (op === "start") Object.assign(me, { on: me.wifi !== false, tag: a, dev: b, book: c });
      else if (op === "stop") Object.assign(me, { on: false, tag: "", dev: "", book: "", offer: "" });
      else if (op === "offer") {
        me.offer = a;
        me.offers++;
      } else if (op === "sync")
        for (const o of phones)
          if (o.tag === me.tag) await swap(me, o);
          else if (op === "reach") {
            const o = phones.find(x => x.ip === a && x.port === b);
            if (o && o.tag === me.tag) await swap(me, o);
          }
    });
    await ctx.addInitScript(() => {
      const W = /** @type {any} */ (window);
      W.SAVED = [];
      W.STOPS = [];
      W.FORGOT = [];
      W.WIFI = true;
      W.INBOX = [];
      W.BATTERY = true;
      W.ADDR = "";
      W.Android = {
        getColors: () => null,
        setBars() {},
        setWidget() {},
        setReminders() {},
        getVersion: () => "1.5.8-dev",
        phoneName: () => "Pixel 8",
        saveFile(name, mime, text) {
          W.SAVED.push({ name, text });
          setTimeout(() => W.tallySaved(true), 0);
        },
        lanStart: (tag, dev, book) => W.net("start", tag, dev, book),
        lanStop(forget) {
          W.STOPS.push(forget);
          W.net("stop");
        },
        lanOffer: text => W.net("offer", text),
        lanSync: () => W.net("sync"),
        lanReach: (host, port) => W.net("reach", host, port),
        lanForget(dev) {
          W.FORGOT.push(dev);
        },
        lanInbox() {
          const t = JSON.stringify(W.INBOX);
          W.INBOX = [];
          return t;
        },
        reminderHealth: () => JSON.stringify({ notif: true, exact: true, battery: W.BATTERY }),
        lanStatus: () => JSON.stringify({ wifi: W.WIFI, ip: W.WIFI ? W.ADDR : "", port: W.WIFI ? 53340 : 0, on: true }),
      };
    });
    const page = await ctx.newPage();
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(ip => /** @type {any} */ (window.ADDR = ip), me.ip);
    await page.goto(appUrl);
    await page.waitForTimeout(300);
    me.page = page;
    phones.push(me);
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
  const settle = p => p.waitForTimeout(500);

  // ---- Ayah shares his notebook
  const A = await phone(1);
  await seed(A, [{ id: "c", name: "Cash", type: "cash", currency: "USD", opening: 100 }], [ex("a1", 10, "c")]);
  await settings(A);
  ok(await A.isVisible("text=Shared notebook"), "Settings has a Shared notebook section");
  ok(await A.isVisible("text=Phones on the same Wi-Fi keep it in step by themselves"), "…saying how it works");
  await tap(A, '[data-act="book-share"]');
  ok(await A.isVisible("text=Anyone with this notebook’s QR can read and change it."), "Share: says who can open it");
  ok((await A.inputValue("#book-name")) === "Pixel 8", "…and suggests the phone's own name");
  ok(!(await A.isVisible("text=Pick the folder")), "…and asks for no folder");
  await A.fill("#book-name", "Ayah");
  await tap(A, '[data-act="book-make"]');
  await settle(A);
  const a = at(A);
  let r = await A.evaluate(() => ({
    key: !!(S.sync && S.sync.key),
    dev: S.sync && S.sync.dev,
    book: S.sync && S.sync.book,
  }));
  ok(
    r.key && a.on && a.dev === r.dev && a.book === r.book && /^[A-Za-z0-9_-]{12}$/.test(a.tag),
    "Share: shared, and listening on the Wi-Fi"
  );
  ok(
    !a.tag.includes(r.book) && !a.tag.includes(r.dev),
    "…announced by a tag that names neither the notebook nor the phone"
  );
  ok(
    a.offer && !/"lists"|"Cash"/.test(a.offer) && JSON.parse(a.offer).tally === "member",
    "…handing a sealed state: nothing reads in the clear"
  );
  ok(await A.isVisible("#book-qr svg"), "Share: the QR shows at once, for the next phone");
  const code = (await A.textContent("#book-code-text")).trim();
  ok(
    /^tally1:[A-Za-z0-9]+:[A-Za-z0-9_-]{43}:Ayah:192\.168\.1\.1:53340$/.test(code),
    "…its code with the notebook, its key, the name and his address"
  );

  // ---- Ibu joins with the code
  const B = await phone(2);
  await seed(B, [{ id: "x", name: "Old wallet", type: "cash", currency: "USD", opening: 5 }], []);
  await settings(B);
  await tap(B, '[data-act="book-join-ask"]');
  await B.waitForSelector("#book-code"); // no camera here: the code is asked for at once
  ok(await B.isVisible("text=The camera didn’t open."), "Join with no camera: says so and asks for the code");
  await B.fill("#book-name", "Ibu");
  await B.fill("#book-code", "tally1:nothing");
  await tap(B, '[data-act="book-join-code"]');
  ok((await snackText(B)).includes("isn’t a shared notebook’s code"), "Join: a code that isn't one is refused");
  await B.fill("#book-code", code);
  await tap(B, '[data-act="book-join-code"]');
  await settle(B);
  ok(
    await B.isVisible("text=Replace this phone’s notebook?"),
    "Join: his notebook came over the Wi-Fi, and she is asked first, as her phone has a notebook of its own"
  );
  await tap(B, '[data-act="ask-ok"]');
  await settle(B);
  r = await B.evaluate(() => ({
    backup: /** @type {any} */ (window).SAVED.some(f => /Old wallet/.test(f.text)),
    shared: !!(S.sync && S.sync.key),
    accounts: S.accounts.map(x => x.name),
    txns: S.txns.map(t => t.id),
    screen: V.screen,
    snack: $("#snack").textContent,
  }));
  ok(r.backup && r.shared, "Join: her own notebook is saved as a backup first, then she joins");
  ok(r.accounts.join() === "Cash" && r.txns.join() === "a1", "…and has his notebook");
  ok(r.screen === "home" && r.snack.includes("You joined the shared notebook"), "…on Home, saying so");
  const b = at(B);
  ok(b.on && b.tag === a.tag && b.dev && b.dev !== a.dev && b.offer, "…and swaps from now on, as a phone of its own");
  await A.evaluate(() => Android.lanSync());
  await settle(A);
  ok(
    (await A.evaluate(() =>
      Object.values(S.sync.members)
        .map(m => m.name)
        .sort()
        .join()
    )) === "Ayah,Ibu",
    "Ayah's phone now knows hers"
  );

  // ---- what Ibu writes reaches Ayah
  await B.evaluate(
    e => {
      S.txns.push(e);
      commit();
      bookWriteNow();
    },
    ex("b1", 7, "c")
  );
  await settle(A);
  r = await A.evaluate(() => ({
    ids: S.txns
      .map(t => t.id)
      .sort()
      .join(),
    snack: $("#snack").textContent,
  }));
  ok(r.ids === "a1,b1", "Ibu's entry reaches Ayah as soon as she writes it");
  ok(r.snack.includes("1 new entry from Ibu"), "…and says so");

  // ---- not while a sheet is open
  await A.evaluate(() => ($("#sheet").innerHTML = '<div class="sheet">open</div>'));
  await B.evaluate(
    e => {
      S.txns.push(e);
      commit();
      bookWriteNow();
    },
    ex("b2", 3, "c")
  );
  await settle(A);
  ok(!(await A.evaluate(() => S.txns.some(t => t.id === "b2"))), "a sheet open on Ayah's phone: what came waits");
  await A.evaluate(() => ($("#sheet").innerHTML = ""));
  await A.waitForTimeout(1800);
  ok(await A.evaluate(() => S.txns.some(t => t.id === "b2")), "…and is merged once it closes");

  // ---- who wrote what (§7.3): the entry says so, and History filters by it
  r = await A.evaluate(ibu => {
    txSheet("b1");
    const by = $("#tx-by") && $("#tx-by").textContent;
    closeSheet();
    txSheet("a1");
    const mine = $("#tx-by") && $("#tx-by").textContent;
    closeSheet();
    V.screen = "history";
    render();
    filtersSheet();
    const sec = [...document.querySelectorAll("#sheet .sec")].some(e => e.textContent === "Written by"),
      chips = [...document.querySelectorAll('#sheet [data-k="by"]')].map(e => e.textContent.trim());
    closeSheet();
    HF = { ...histBlank(), by: ibu };
    render();
    const ids = histList()
        .map(t => t.id)
        .sort()
        .join(),
      chip = $("#app .hchips") && $("#app .hchips").textContent;
    histClear();
    render();
    return { by, mine, sec, chips, ids, chip };
  }, b.dev);
  ok(r.by === "Written by Ibu" && r.mine === "Written by Ayah", "an opened entry says which phone wrote it");
  ok(
    r.sec && r.chips.join("|") === "✓Everyone|Ibu 2|Ayah 1",
    "Filters → Written by: each phone, the one with most entries first, with its count"
  );
  ok(r.ids === "b1,b2" && r.chip.includes("Written by Ibu"), "…and picking Ibu lists only hers, with a chip saying so");

  // ---- phones that agree send nothing new
  await A.evaluate(() => Android.lanSync());
  await B.evaluate(() => Android.lanSync());
  await settle(A);
  const before = [a.offers, b.offers];
  const saved = await A.evaluate(() => localStorage.getItem(LS));
  await A.evaluate(() => bookUp());
  await B.evaluate(() => bookUp());
  await A.evaluate(() => Android.lanSync());
  await settle(A);
  ok(
    a.offers - before[0] <= 1 && b.offers - before[1] <= 1,
    "once both phones agree, swapping again hands nothing new (one state each, from starting again)"
  );
  ok((await A.evaluate(() => localStorage.getItem(LS))) === saved, "…and saves nothing");

  // ---- Ayah's Tally closed: what Ibu writes reaches his phone at a quarter hour's meeting, into its inbox
  a.on = false;
  await B.evaluate(
    e => {
      S.txns.push(e);
      commit();
      bookWriteNow();
    },
    ex("b3", 4, "c")
  );
  await settle(B);
  ok(!(await A.evaluate(() => S.txns.some(t => t.id === "b3"))), "Ayah's Tally closed: nothing reaches the page");
  await A.evaluate(t => /** @type {any} */ (window.INBOX = [t]), b.offer); // the meeting, in the shell
  a.on = true;
  await A.evaluate(() => bookUp()); // Ayah opens Tally
  await settle(A);
  r = await A.evaluate(() => ({
    has: S.txns.some(t => t.id === "b3"),
    snack: $("#snack").textContent,
    left: /** @type {any} */ (window).INBOX.length,
  }));
  ok(
    r.has && r.snack.includes("1 new entry from Ibu") && !r.left,
    "…and is merged as he opens it, saying so, the inbox taken"
  );

  // ---- a state sealed with another key
  const sealed = await A.evaluate(async () => {
    const c = await bookSeal(
      bookNewKey(),
      S.sync.book,
      "ZED",
      JSON.stringify({ ...bookOut(S), dev: "ZED", name: "Stranger" })
    );
    return JSON.stringify({ tally: "member", format: 1, book: S.sync.book, dev: "ZED", ...c });
  });
  const was = await B.evaluate(() => bookText([S.txns, S.sync.members]));
  await deliver(b, sealed);
  await settle(B);
  ok(
    (await B.evaluate(() => bookText([S.txns, S.sync.members]))) === was,
    "a state sealed with another key is left alone"
  );

  // ---- Settings: the phones, and off Wi-Fi
  await settings(B);
  const list = await B.$$eval(".book-phone", els => els.map(e => e.textContent));
  ok(
    list.length === 2 &&
      /^Ibu · this phone/.test(list[0]) &&
      /^Ayah/.test(list[1]) &&
      /Last change: Today/.test(list[1]),
    "Settings lists the phones, this one first, each with its last change"
  );
  ok(
    !(await B.isVisible("#book-off")) && !(await B.isVisible("#book-held")),
    "on Wi-Fi, and Tally free to run: nothing to say"
  );
  await B.evaluate(() => /** @type {any} */ (window.BATTERY = false));
  await settings(B);
  ok(await B.isVisible("text=Sync while Tally is closed"), "battery-optimised: says it may hold the meetings back");
  ok(await B.isVisible('#book-held [data-act="rem-fix"][data-v="battery"]'), "…with Allow, to Android's battery popup");
  await B.evaluate(() => /** @type {any} */ (window.BATTERY = true));
  await B.evaluate(() => /** @type {any} */ (window.WIFI = false));
  await settings(B);
  ok(await B.isVisible("text=Connect to Wi-Fi to sync."), "off Wi-Fi: says so");
  await tap(B, '[data-act="book-now"]');
  ok((await snackText(B)).includes("Connect to Wi-Fi to sync."), "…and Sync now says it too");
  await B.evaluate(() => /** @type {any} */ (window.WIFI = true));

  // ---- a phone that can't be reached
  const C = await phone(3);
  await settings(C);
  await C.evaluate(() => (BOOK_JOIN_MS = 800));
  a.on = false; // Ayah's Tally in the background
  b.on = false;
  await tap(C, '[data-act="book-join-ask"]');
  await C.waitForSelector("#book-code");
  await C.fill("#book-code", code);
  await tap(C, '[data-act="book-join-code"]');
  ok(await C.isVisible("text=Connecting to Ayah…"), "Join: says it is connecting to the phone that showed the code");
  await C.waitForTimeout(900);
  ok(await C.isVisible("text=Can’t reach Ayah."), "…and, nothing answering, that it can't reach it");
  a.on = true; // Ayah opens Tally again
  await tap(C, '[data-act="book-join-retry"]');
  await settle(C);
  r = await C.evaluate(() => ({
    shared: !!(S.sync && S.sync.key),
    ids: S.txns
      .map(t => t.id)
      .sort()
      .join(),
  }));
  ok(
    r.shared && r.ids === "a1,b1,b2,b3",
    "Try again, with Ayah's Tally open: joined (an empty notebook isn't asked about)"
  );
  b.on = true;

  // ---- Ayah removes the third phone (§7.4): a new key; Ibu scans the new QR; the removed phone gets nothing new
  const c = at(C),
    oldTag = a.tag,
    oldKey = await A.evaluate(() => S.sync.key);
  await A.evaluate(() => Android.lanSync()); // Ayah's phone knows the third one
  await settle(A);
  await settings(A);
  ok(
    (await A.$$eval(".book-phone", els => els.map(e => e.querySelector("b").textContent))).length === 3,
    "Ayah's Settings lists three phones"
  );
  await tap(A, `.book-rm[data-v="${c.dev}"]`);
  ok(await A.isVisible("text=Remove Pixel 8?"), "Remove: asks first, naming the phone");
  ok(await A.isVisible("text=gets nothing new"), "…saying it keeps what it has and gets nothing new");
  await tap(A, '[data-act="ask-ok"]');
  await settle(A);
  r = await A.evaluate(
    dev => ({
      key: S.sync.key,
      out: S.sync.members[dev].out,
      rows: [...document.querySelectorAll(".book-phone b")].map(e => e.textContent).join(),
      qr: !!$("#book-qr svg"),
      code: $("#book-code-text").textContent.trim(),
      snack: $("#snack").textContent,
      forgot: /** @type {any} */ (window).FORGOT.includes(dev),
    }),
    c.dev
  );
  ok(r.key !== oldKey && r.out === 1 && a.tag !== oldTag, "…removed: the notebook has a new key, and so a new tag");
  ok(r.rows === "Ayah,Ibu" && r.forgot, "…the phone is off the list, and its address isn't tried any more");
  ok(
    r.qr && r.code.includes(r.key) && r.snack.includes("Scan the new QR on the other phones"),
    "…and the new QR shows at once"
  );
  const newCode = r.code;

  // Ibu's phone still has the old key: it hears the code changed
  await B.evaluate(() => (BOOK_SEEN.clear(), 0));
  await deliver(b, a.offer);
  await settle(B);
  await settings(B);
  ok(
    await B.isVisible("text=Ayah changed this notebook’s code."),
    "Ibu's phone, with the old key: says Ayah changed the code"
  );
  await tap(B, '[data-act="book-rekey"]');
  await B.waitForSelector("#book-code");
  ok(!(await B.isVisible("#pop #book-name")), "…scanning again asks no name: the phone keeps its own");
  await B.fill("#book-code", newCode);
  await tap(B, '[data-act="book-join-code"]');
  await settle(B);
  r = await B.evaluate(() => ({
    key: S.sync.key,
    rekey: !!$("#book-rekey"),
    snack: $("#snack").textContent,
    n: S.txns.length,
  }));
  ok(r.key === (await A.evaluate(() => S.sync.key)) && b.tag === a.tag, "…the new QR scanned: Ibu has the new key");
  ok(!r.rekey && r.snack.includes("Code updated") && r.n === 4, "…keeping her notebook, and the notice goes");
  await A.evaluate(
    e => {
      S.txns.push(e);
      commit();
      bookWriteNow();
    },
    ex("a2", 2, "c")
  );
  await settle(B);
  r = await B.evaluate(
    dev => ({ has: S.txns.some(t => t.id === "a2"), out: S.sync.members[dev] && S.sync.members[dev].out }),
    c.dev
  );
  ok(r.has && r.out === 1, "Ayah's new entry reaches Ibu, whose phone now knows the third one is out too");

  // the removed phone: what it writes reaches no one; what it gets, it can't open
  await C.evaluate(
    e => {
      S.txns.push(e);
      commit();
      bookWriteNow();
    },
    ex("c1", 9, "c")
  );
  await settle(C);
  await deliver(a, c.offer); // even handed straight to Ayah's phone
  await deliver(b, c.offer);
  await deliver(c, a.offer);
  await settle(A);
  r = {
    a: await A.evaluate(() => S.txns.some(t => t.id === "c1")),
    b: await B.evaluate(() => S.txns.some(t => t.id === "c1")),
    c: await C.evaluate(() => S.txns.some(t => t.id === "a2")),
  };
  ok(!r.a && !r.b && !r.c, "the removed phone's entry reaches no one, and Ayah's new one doesn't reach it");

  // ---- Delete all data in a shared notebook: asked first, then this phone leaves, and the swapping stops
  await settings(C);
  await tap(C, '[data-act="wipe"]');
  ok(await C.isVisible("text=Leave the shared notebook?"), "Delete all data, shared: asks first about leaving");
  await tap(C, '[data-act="pd-close"]');
  ok(!!(await C.evaluate(() => S.sync)) && c.on, "…Cancel: still shared, nothing deleted");
  await tap(C, '[data-act="wipe"]');
  await tap(C, '[data-act="ask-ok"]');
  ok(await C.isVisible("text=Delete without a backup"), "…Continue: then the usual backup question");
  await C.click("text=Delete without a backup");
  await C.waitForTimeout(300);
  await C.click('#pop button:has-text("Delete")');
  await C.waitForTimeout(300);
  r = await C.evaluate(() => ({ sync: !!S.sync, n: S.txns.length, stops: /** @type {any} */ (window).STOPS }));
  ok(
    !r.sync && !r.n && r.stops.join() === "true" && !c.on,
    "…deleted on this phone, which left: the shell stops and forgets the notebook"
  );
  ok((await A.evaluate(() => S.txns.length)) === 5, "the other phones keep theirs");

  // ---- leave
  await settings(B);
  await tap(B, '[data-act="book-leave"]');
  await tap(B, '[data-act="ask-ok"]');
  r = await B.evaluate(() => ({ shared: !!S.sync, stops: /** @type {any} */ (window).STOPS, n: S.txns.length }));
  ok(
    !r.shared && r.stops.join() === "true" && !b.on && r.n === 5,
    "Leave: the notebook stays, unshared, and the swapping stops"
  );

  ok(!errors.length, "no page errors" + (errors.length ? ": " + errors.join(" | ") : ""));
  await browser.close();
  process.exit(fails ? 1 : 0);
})();
