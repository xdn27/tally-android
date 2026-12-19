// A shared notebook's merge (docs/specs/sync.md §10, tests 1–11, 13 and 14; 12, Undo after a merge, comes with the
// screens). Each case keeps two or three phones as notebooks in the page, each with its own sync data (S.sync),
// changes them as the app would, passes their states through JSON as the shared folder would, and merges them
// (bookMerge). Every phone must end with the same notebook whatever order it merges in, and balances must be what the
// money really did: an entry one phone never saw counts in a balance fix set on the other (§4.2), an account deleted
// on one phone while the other wrote in it comes back archived (§5.2), and once phones agree, saving and merging again
// changes nothing.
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
    window.Android = { getColors: () => null, setBars() {}, setWidget() {}, setReminders() {} };
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(appUrl);
  await page.waitForTimeout(300);

  /* the helpers every case uses, in the page */
  await page.evaluate(() => {
    /* versions' "now" in these cases (ms), ahead of the clock that makes and joins the notebook; entries' ts are set by
       each case */
    const T0 = Date.now() + 1e6;
    const W = /** @type {any} */ (window);
    W.T0 = T0;
    W.seed = () =>
      migrate({
        v: 8,
        settings: { cur: "USD", lastCheck: "2026-06-17", week: 1, clock: "24" },
        accounts: [
          { id: "c", name: "Cash", type: "cash", currency: "USD", opening: 100, archived: false },
          { id: "e", name: "Everyday", type: "bank", currency: "USD", opening: 1000, archived: false },
        ],
        txns: [],
        loans: [],
        assets: [],
      });
    /* an expense, an income and so on, as the forms write them */
    W.ex = (id, ts, date, amount, account, more) => ({
      id,
      ts,
      date,
      type: "expense",
      amount,
      account,
      note: "",
      cat: "food",
      ...more,
    });
    /* runs fn with phone s as the notebook in use (the app's functions work on S) */
    W.on = (s, fn) => {
      const keep = S;
      S = s;
      RBC = LPC = null;
      try {
        return fn();
      } finally {
        S = keep;
        RBC = LPC = null;
      }
    };
    W.bal = s => W.on(s, () => balances());
    /* runs fn at time ms on the versions' clock (bookNow) */
    W.at = (ms, fn) => {
      const keep = bookNow;
      bookNow = () => ms;
      try {
        return fn();
      } finally {
        bookNow = keep;
      }
    };
    W.stamp = (s, ms) => W.at(ms, () => bookStamp(s));
    /* a phone's file as the others read it: through JSON, checked */
    W.file = (s, now) => {
      W.stamp(s, now);
      return bookIn(JSON.parse(JSON.stringify(bookOut(s))), s.sync.book);
    };
    /* every phone reads every other's file, then each merges: the new notebooks, in the same order */
    W.swap = (phones, now) => {
      const files = phones.map(p => W.file(p, now));
      return phones.map(p => W.at(now, () => bookMerge(p, files).s));
    };
    /* phone A makes the notebook, B (and C) join it */
    W.family = (n = 2, s = W.seed()) => {
      const a = bookStart(s, { book: "BK1", dev: "A", name: "Ayah" });
      const out = [a];
      ["B", "C"].slice(0, n - 1).forEach(d => {
        const j = migrate({});
        out.push(bookJoin(j, { book: "BK1", dev: d, name: d === "B" ? "Ibu" : "Kakak" }, [W.file(a, T0)]).s);
      });
      return out;
    };
    /* what a notebook holds, as text, to compare phones: the shared lists (entries by id), shared settings */
    W.view = s =>
      bookText([
        BOOK_KINDS.map(k => (k === "txns" ? s[k].slice().sort((a, b) => (a.id < b.id ? -1 : 1)) : s[k])),
        bookSettings(s),
      ]);
    /* what is the same on every phone: the view and the versions */
    W.same = phones =>
      phones.every(
        p =>
          W.view(p) === W.view(phones[0]) &&
          bookText([p.sync.ver, p.sync.gone, p.sync.order]) ===
            bookText([phones[0].sync.ver, phones[0].sync.gone, phones[0].sync.order])
      );
    /* a balance fix as "Doesn't match?" saves it: what the account holds now, as a fix dated date at ts */
    W.fix = (s, id, account, holds, date, ts) =>
      W.on(s, () => {
        const x = { id, ts, type: "adjust", amount: rnd(holds - balances()[account]), account, date, note: "" };
        S.txns.push(x);
        return x;
      });
  });

  // ---- joining
  let r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    const [a, b] = W.family();
    return {
      same: W.same([a, b]),
      accs: b.accounts.map(x => x.name).join(","),
      cur: b.settings.cur,
      stampB: W.stamp(b, W.T0 + 2),
      stampA: W.stamp(a, W.T0 + 2),
    };
  });
  ok(r.same, "join: the new phone holds the same notebook, with the same versions");
  ok(r.accs === "Cash,Everyday" && r.cur === "USD", "join: accounts and main currency come from the notebook");
  ok(r.stampB === 0 && r.stampA === 0, "join: nothing to stamp afterwards on either phone");

  // ---- 1 · both phones write while apart
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    let [a, b] = W.family();
    a.txns.push(W.ex("a1", W.T0 + 10, "2026-06-17", 10, "c"));
    b.txns.push(W.ex("b1", W.T0 + 20, "2026-06-17", 20, "c"));
    b.txns.push(W.ex("b2", W.T0 + 30, "2026-06-17", 5, "e"));
    const files = [W.file(a, W.T0 + 100), W.file(b, W.T0 + 100)],
      ra = bookMerge(a, files),
      rb = bookMerge(b, files.slice().reverse());
    return {
      same: W.same([ra.s, rb.s]),
      n: ra.s.txns.length,
      cash: W.bal(ra.s).c,
      cashB: W.bal(rb.s).c,
      every: W.bal(rb.s).e,
      gotA: ra.got,
      gotB: rb.got,
      changed: ra.changed,
    };
  });
  ok(r.same, "1: both phones end with the same notebook, whichever order they merge in");
  ok(r.n === 3 && r.cash === 70 && r.cashB === 70 && r.every === 995, "1: every entry, and balances that add them all");
  ok(
    JSON.stringify(r.gotA) === '{"B":2}' && JSON.stringify(r.gotB) === '{"A":1}' && r.changed,
    "1: the merge says what came from whom"
  );

  // ---- 2 · the fix example of §4.2
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    let [a, b] = W.family();
    a.txns.push(W.ex("a1", W.T0 + 1000, "2026-06-17", 50, "c")); // Ayah spends 50 of the 100
    const f = W.fix(b, "fb", "c", 50, "2026-06-17", W.T0 + 2000); // Ibu counts 50, not having seen it: a fix of −50
    const before = f.amount;
    [a, b] = W.swap([a, b], W.T0 + 3000);
    const fa = a.txns.find(t => t.id === "fb");
    return { before, same: W.same([a, b]), cashA: W.bal(a).c, cashB: W.bal(b).c, fix: fa.amount, set: fa.set };
  });
  ok(r.before === -50, "2: Ibu's fix, set without Ayah's expense, takes 50 off");
  ok(r.cashA === 50 && r.cashB === 50, "2: after the merge Cash holds 50 on both phones, as counted (not 0)");
  ok(r.fix === 0 && r.set === -50 && r.same, "2: the fix comes to 0 and keeps what it was set to; phones agree");

  // ---- 3 · a fix saved twice that day, an unseen entry before the first save
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    let [a, b] = W.family();
    a.txns.push(W.ex("a1", W.T0 + 1000, "2026-06-17", 30, "c"));
    W.fix(b, "f1", "c", 90, "2026-06-17", W.T0 + 2000); // −10
    W.on(b, () => {
      const x = {
        id: "f2",
        ts: W.T0 + 2500,
        type: "adjust",
        amount: rnd(80 - balances().c),
        account: "c",
        date: "2026-06-17",
        note: "",
      };
      fixFold(
        S.txns.find(t => t.id === "f1"),
        x,
        S.txns
      ); // the second save that day folds in: steps −10, −10
    });
    const steps = b.txns.find(t => t.id === "f1").steps.length;
    [a, b] = W.swap([a, b], W.T0 + 3000);
    const f = b.txns.find(t => t.id === "f1");
    return {
      steps,
      same: W.same([a, b]),
      cash: W.bal(b).c,
      sum: rnd(f.steps.reduce((s, x) => s + x.amount, 0)),
      amt: f.amount,
    };
  });
  ok(r.steps === 2, "3: Ibu's two saves fold into one fix with two steps");
  ok(r.cash === 80 && r.same, "3: Cash holds 80, the last count, on both phones once Ayah's 30 arrives");
  ok(r.sum === r.amt, "3: the steps still add up to the fix");

  // ---- 4 · an entry backdated after a fix, as on one phone
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    let [a, b] = W.family();
    W.fix(a, "fa", "c", 80, "2026-06-17", W.T0 + 1000); // Ayah: Cash holds 80 (−20)
    [a, b] = W.swap([a, b], W.T0 + 2000);
    b.txns.push(W.ex("late", W.T0 + 3000, "2026-06-15", 5, "c")); // Ibu finds a receipt from Monday, not taken out
    W.on(b, () => {
      const t = W.ex("took", W.T0 + 3100, "2026-06-15", 8, "c");
      S.txns.push(t);
      fixApply(t, entry("fa")); // … and one taken out of the fix
    });
    const one = W.bal(b).c;
    [a, b] = W.swap([a, b], W.T0 + 4000);
    return { one, cashA: W.bal(a).c, cashB: W.bal(b).c, same: W.same([a, b]) };
  });
  ok(r.one === 75, "4: on Ibu's phone the receipt not taken out lowers Cash (80 − 5); the one taken out doesn't");
  ok(r.cashA === 75 && r.cashB === 75 && r.same, "4: after the merge, the same 75 on both phones");

  // ---- 5 · the same entry changed on two phones
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    const run = (first, second) => {
      let [a, b] = W.family();
      a.txns.push(W.ex("x", W.T0 + 10, "2026-06-17", 10, "c"));
      [a, b] = W.swap([a, b], W.T0 + 100);
      first(a);
      W.stamp(a, W.T0 + 200);
      second(b);
      W.stamp(b, W.T0 + 300);
      [a, b] = W.swap([a, b], W.T0 + 400);
      return { x: a.txns.find(t => t.id === "x") || null, same: W.same([a, b]) };
    };
    const edit = (k, v) => s => (s.txns.find(t => t.id === "x")[k] = v),
      del = s => (s.txns = s.txns.filter(t => t.id !== "x"));
    return {
      both: run(edit("amount", 12), edit("note", "lunch")),
      delLater: run(edit("amount", 12), del),
      editLater: run(del, edit("note", "lunch")),
    };
  });
  ok(
    r.both.x.note === "lunch" && r.both.x.amount === 10 && r.both.same,
    "5: two edits of one entry: the newer wins whole (the other's change is lost, as the spec accepts)"
  );
  ok(r.delLater.x === null && r.delLater.same, "5: a delete after an edit wins: the entry is gone on both");
  ok(r.editLater.x && r.editLater.x.note === "lunch" && r.editLater.same, "5: an edit after a delete brings it back");

  // ---- 6 · an account deleted on one phone while the other writes in it
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    let [a, b] = W.family();
    W.on(a, () => dropAccount("e", false));
    b.txns.push(W.ex("b1", W.T0 + 500, "2026-06-17", 25, "e"));
    const files = [W.file(a, W.T0 + 600), W.file(b, W.T0 + 600)],
      ra = bookMerge(a, files),
      rb = bookMerge(b, files);
    const acc = ra.s.accounts.find(x => x.id === "e");
    return {
      acc: acc ? { archived: acc.archived } : null,
      entry: !!ra.s.txns.find(t => t.id === "b1"),
      kept: ra.kept,
      bal: W.bal(ra.s).e,
      same: W.same([ra.s, rb.s]),
    };
  });
  ok(r.acc && r.acc.archived && r.entry, "6: the account comes back archived, with Ibu's entry in it");
  ok(r.bal === 975 && r.same, "6: its balance counts the entry; both phones agree");
  ok(r.kept.length === 1 && r.kept[0].name === "Everyday", "6: the merge says what it kept");

  // ---- 7 · a purchase with its charge
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    let [a, b] = W.family();
    b.txns.push(
      W.ex("p", W.T0 + 500, "2026-06-17", 40, "e", { feeId: "pf", cat: "shopping" }),
      W.ex("pf", W.T0 + 501, "2026-06-17", 2, "e", { feeOf: "p", cat: "shopping" })
    );
    [a, b] = W.swap([a, b], W.T0 + 600);
    const p = a.txns.find(t => t.id === "p"),
      f = a.txns.find(t => t.id === "pf");
    return { linked: p.feeId === "pf" && f.feeOf === "p", part: W.on(a, () => spendCat(f)), bal: W.bal(a).e };
  });
  ok(r.linked && r.part === "shopping" && r.bal === 958, "7: a charge arrives linked to its purchase, in its category");

  // ---- 8 · a loan's last draw deleted on one phone while the other records a payment
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    const s = W.seed();
    s.loans.push({
      id: "L",
      ts: 1,
      kind: "lend",
      person: "Budi",
      account: "c",
      date: "2026-06-10",
      note: "",
      status: "open",
    });
    s.txns.push({
      id: "d",
      ts: 2,
      date: "2026-06-10",
      type: "loan",
      amount: 40,
      account: "c",
      note: "",
      dir: "out",
      loan: "L",
      principal: true,
    });
    let [a, b] = W.family(2, s);
    W.on(a, () => deleteEntries(["d"]));
    b.txns.push({
      id: "pay",
      ts: W.T0 + 500,
      date: "2026-06-17",
      type: "loan",
      amount: 15,
      account: "c",
      note: "",
      dir: "in",
      loan: "L",
    });
    const gone = !a.loans.length;
    [a, b] = W.swap([a, b], W.T0 + 600);
    return {
      gone,
      loan: a.loans.length,
      draw: !!a.txns.find(t => t.id === "d"),
      pay: !!a.txns.find(t => t.id === "pay"),
      left: W.on(a, () => loanInfo(loan("L")).left),
      same: W.same([a, b]),
    };
  });
  ok(r.gone, "8: deleting the only draw on Ayah's phone deletes the lending there");
  ok(r.loan === 1 && r.draw && r.pay && r.same, "8: after the merge the lending, its draw and Ibu's payment are back");
  ok(r.left === 25, "8: what Budi still owes counts the payment (40 − 15)");

  // ---- 9 · both phones fix the same account the same day
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    let [a, b] = W.family();
    W.fix(a, "fa", "c", 90, "2026-06-17", W.T0 + 1000);
    W.fix(b, "fb", "c", 90, "2026-06-17", W.T0 + 1100);
    [a, b] = W.swap([a, b], W.T0 + 2000);
    const n1 = [W.stamp(a, W.T0 + 2100), W.stamp(b, W.T0 + 2100)];
    [a, b] = W.swap([a, b], W.T0 + 2200);
    return {
      fixes: a.txns
        .filter(t => t.type === "adjust")
        .map(t => t.id + ":" + t.amount)
        .join(","),
      cash: W.bal(a).c,
      cashB: W.bal(b).c,
      n1,
      same: W.same([a, b]),
    };
  });
  ok(r.cash === 90 && r.cashB === 90, "9: two phones counting the same 90 give 90, not 80");
  ok(r.fixes === "fa:-10,fb:0", "9: each phone's fix stays its own; the later one comes to 0");
  ok(r.n1.join() === "0,0" && r.same, "9: no back and forth after the merge");

  // ---- 10 · order: one phone drags, the other adds
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    let [a, b] = W.family();
    a.accounts.reverse(); // Ayah drags Everyday above Cash
    W.stamp(a, W.T0 + 500);
    b.accounts.push({
      id: "w",
      name: "Wallet",
      type: "cash",
      currency: "USD",
      opening: 0,
      archived: false,
      i: "",
      e: "",
      c: "",
    });
    [a, b] = W.swap([a, b], W.T0 + 600);
    return { a: a.accounts.map(x => x.id).join(), b: b.accounts.map(x => x.id).join() };
  });
  ok(r.a === "e,c,w" && r.b === "e,c,w", "10: Ayah's drag wins, and Ibu's new account comes last on both phones");

  // ---- 11 · a phone whose clock is a day behind
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    let [a, b] = W.family();
    a.txns.push(W.ex("x", W.T0 + 10, "2026-06-17", 10, "c"));
    [a, b] = W.swap([a, b], W.T0 + 100);
    b.txns.find(t => t.id === "x").note = "from a slow clock";
    const late = W.T0 - 86400000;
    W.stamp(b, late);
    const files = [W.file(a, W.T0 + 200), W.file(b, late)];
    const ra = bookMerge(a, files).s;
    return { note: ra.txns.find(t => t.id === "x").note, ver: b.sync.ver["txns:x"][0] > a.sync.ver["txns:x"][0] };
  });
  ok(r.ver && r.note === "from a slow clock", "11: a change made after reading still wins, though its clock is behind");

  // ---- 13 · once phones agree, nothing moves
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    let [a, b, c] = W.family(3);
    a.txns.push(W.ex("a1", W.T0 + 10, "2026-06-17", 10, "c"));
    W.fix(b, "fb", "c", 85, "2026-06-17", W.T0 + 20);
    c.accounts[0].name = "Dompet";
    [a, b, c] = W.swap([a, b, c], W.T0 + 100);
    const stamps = [a, b, c].map(p => W.stamp(p, W.T0 + 200)),
      files = [a, b, c].map(p => W.file(p, W.T0 + 300)),
      again = [a, b, c].map(p => bookMerge(p, files).changed);
    return { same: W.same([a, b, c]), stamps, again, cash: W.bal(c).c, name: a.accounts[0].name };
  });
  ok(r.same && r.cash === 85 && r.name === "Dompet", "13: three phones agree after one exchange");
  ok(r.stamps.join() === "0,0,0", "13: saving afterwards stamps nothing");
  ok(r.again.join() === "false,false,false", "13: merging again changes nothing");

  // ---- 14 · stored data
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    const [a] = W.family();
    W.fix(a, "fa", "c", 90, "2026-06-17", W.T0 + 1000);
    W.stamp(a, W.T0 + 1100);
    const text = JSON.stringify(a),
      back = migrate(JSON.parse(text), true),
      plain = migrate(JSON.parse(text)),
      broken = migrate({ ...JSON.parse(text), sync: { ...a.sync, book: "not an id!" } }, true),
      bad = JSON.parse(text);
    bad.txns.find(t => t.id === "fa").knew = { A: "yesterday", "B!": a.sync.clock, B: a.sync.clock };
    const f = migrate(bad, true).txns.find(t => t.id === "fa");
    const keep = S;
    S = a;
    const json = bookPlainJson();
    S = keep;
    return {
      kept: bookText(back.sync) === bookText(a.sync),
      fix: back.txns.find(t => t.id === "fa"),
      plain: plain.sync === undefined,
      broken: broken.sync === undefined,
      knew: Object.keys(f.knew).join(),
      backup: !("sync" in JSON.parse(json)) && JSON.parse(json).txns.length === 1,
    };
  });
  ok(r.kept, "14: the notebook's own saved data keeps its sync data as it was");
  ok(
    r.fix.set === -10 && r.fix.mk === "A" && r.fix.knew.A,
    "14: a fix keeps what it was set to, what it knew, its phone"
  );
  ok(r.plain && r.broken, "14: a backup's sync data, or broken sync data, isn't kept");
  ok(r.knew === "B", "14: only well-formed entries of a fix's knew are kept");
  ok(r.backup, "14: a backup of a shared notebook leaves its sync data out");

  // ---- save() stamps a shared notebook, and a notebook that isn't shared stays as it was
  r = await page.evaluate(() => {
    const W = /** @type {any} */ (window);
    const [a] = W.family(),
      plain = W.seed(),
      keep = S;
    S = a;
    S.txns.push(W.ex("s1", Date.now(), "2026-06-17", 3, "c"));
    save();
    const stamped = !!S.sync.ver["txns:s1"];
    S = plain;
    S.txns.push(W.ex("s2", Date.now(), "2026-06-17", 3, "c"));
    W.fix(S, "fp", "c", 50, "2026-06-17", Date.now());
    save();
    const fx = S.txns.find(t => t.id === "fp");
    const notShared = S.sync === undefined && fx.set === undefined && fx.knew === undefined;
    S = keep;
    save();
    return { stamped, notShared };
  });
  ok(r.stamped, "save(): a change in a shared notebook gets its version");
  ok(r.notShared, "save(): a notebook that isn't shared gets no sync data, and its fixes nothing new");

  ok(!errors.length, "no page errors" + (errors.length ? ": " + errors.join(" | ") : ""));
  await browser.close();
  process.exit(fails ? 1 : 0);
})();
