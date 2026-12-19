// A shared notebook's QR (docs/specs/sync.md §8; js/book.js, js/vendor/): Ayah's phone shows the code as a QR, dark
// on white, after a tap; Ibu's phone scans it with the camera inside the page. Here the camera is Chromium's fake one,
// playing a video made from Ayah's QR, so the whole way runs as on a phone: the library loaded only then, getUserMedia
// under the page's Content-Security-Policy, the picture read every 200 ms, the camera stopped once the code is found,
// and the folder picker opened for joining. A camera that can't open says so and offers the code instead.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium, appUrl, launchOptions } = require("./harness");
let fails = 0;
const ok = (c, m) => {
  console.log((c ? "PASS " : "FAIL ") + m);
  if (!c) fails++;
};
const stub = () => {
  const W = /** @type {any} */ (window);
  W.STARTS = [];
  W.REACHED = [];
  W.Android = {
    getColors: () => null,
    setBars() {},
    setWidget() {},
    setReminders() {},
    getVersion: () => "1.5.8-dev",
    lanStart(tag, dev, book) {
      W.STARTS.push({ tag, dev, book });
    },
    lanStop() {},
    lanOffer() {},
    lanSync() {},
    lanReach(host, port) {
      W.REACHED.push(host + ":" + port);
    },
    lanStatus: () => '{"wifi":true,"ip":"192.168.1.7","port":53340,"on":true}',
  };
};
const settings = p =>
  p.evaluate(() => {
    closeSheet();
    closePop();
    V.screen = "settings";
    render();
  });

(async () => {
  const errors = [];
  // ---- Ayah's phone shows the QR
  let browser = await chromium.launch(launchOptions);
  let ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, locale: "en-US" });
  await ctx.addInitScript(stub);
  let page = await ctx.newPage();
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => /Content Security Policy/i.test(m.text()) && errors.push(m.text()));
  await page.goto(appUrl);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    S = migrate({
      v: 8,
      settings: { cur: "USD" },
      accounts: [{ id: "c", name: "Cash", type: "cash", currency: "USD", opening: 1 }],
    });
    bookStart(S, { book: "BOOK1", dev: "AYAH", name: "Ayah", key: bookNewKey() });
    commit();
  });
  await settings(page);
  ok(!(await page.isVisible("#book-qr")), "the QR is hidden until asked for");
  ok(!(await page.evaluate(() => "qrcode" in window)), "the QR library isn't loaded until then");
  await page.click('[data-act="book-show"]');
  ok(await page.isVisible("text=Add a phone"), "Add a phone opens the QR card");
  await page.waitForSelector("#book-qr svg");
  const code = (await page.textContent("#book-code-text")).trim();
  ok(/^tally1:BOOK1:[A-Za-z0-9_-]{43}:Ayah:192\.168\.1\.7:53340$/.test(code), "Show code: the code is under the QR");
  ok(await page.isVisible("text=Anyone who sees this code can open your notebook."), "…with the warning");
  const bg = await page.evaluate(() => getComputedStyle($("#book-qr svg")).backgroundColor);
  ok(bg === "rgb(255, 255, 255)", "the QR is on white, whatever the theme");
  await settings(page);
  ok(await page.isVisible("#book-qr svg"), "drawn again when Settings is drawn again");
  /* the QR's squares, to film */
  const grid = await page.evaluate(async c => {
    const q = (await bookLib("qrcode.js", "qrcode"))(0, "M");
    q.addData(c);
    q.make();
    const n = q.getModuleCount(),
      rows = [];
    for (let r = 0; r < n; r++) {
      let row = "";
      for (let k = 0; k < n; k++) row += q.isDark(r, k) ? "1" : "0";
      rows.push(row);
    }
    return rows;
  }, code);
  await browser.close();

  // ---- a video of it, as Chromium's fake camera plays (Y4M, grey: Y plane, U and V at 128)
  const W = 480,
    H = 480,
    n = grid.length,
    cell = Math.floor(W / (n + 8)),
    off = Math.floor((W - n * cell) / 2);
  const y = Buffer.alloc(W * H, 235);
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (grid[r][c] === "1")
        for (let dy = 0; dy < cell; dy++)
          y.fill(16, (off + r * cell + dy) * W + off + c * cell, (off + r * cell + dy) * W + off + (c + 1) * cell);
  const uv = Buffer.alloc((W / 2) * (H / 2), 128);
  const frame = Buffer.concat([Buffer.from("FRAME\n"), y, uv, uv]);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tally-qr-")), "qr.y4m");
  fs.writeFileSync(
    file,
    Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), ...Array(10).fill(frame)])
  );

  // ---- Ibu's phone scans it
  const camArgs = [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--use-file-for-fake-video-capture=" + file,
  ];
  browser = await chromium.launch({ ...launchOptions, args: [...(launchOptions.args || []), ...camArgs] });
  ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, locale: "en-US", permissions: ["camera"] });
  await ctx.addInitScript(stub);
  page = await ctx.newPage();
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => /Content Security Policy/i.test(m.text()) && errors.push(m.text()));
  await page.goto(appUrl);
  await page.waitForTimeout(300);
  await settings(page);
  await page.click('[data-act="book-join-ask"]');
  await page.waitForSelector("#book-video");
  await page.fill("#book-name", "Ibu");
  ok(
    await page.isVisible("text=Point the camera at the QR on the other phone."),
    "Join: the camera's picture, with what to point at"
  );
  await page
    .waitForFunction(() => /** @type {any} */ (window).STARTS.length > 0, null, { timeout: 15000 })
    .catch(() => {});
  const r = await page.evaluate(() => ({
    starts: /** @type {any} */ (window).STARTS,
    reached: /** @type {any} */ (window).REACHED,
    pop: $("#pop").textContent,
    video: !!$("#book-video"),
    live: BOOK_STREAM,
    join: BOOK_JOIN && BOOK_JOIN.code,
    name: BOOK_JOIN && BOOK_JOIN.name,
  }));
  ok(
    r.starts.length === 1 && r.starts[0].book === "BOOK1" && r.reached.join() === "192.168.1.7:53340",
    "Scan: the QR is read, and Tally reaches Ayah's phone at the address in it"
  );
  ok(r.pop.includes("Connecting to Ayah…"), "…saying it is connecting to Ayah");
  ok(
    r.join && r.join.book === "BOOK1" && r.join.key.length === 43 && r.name === "Ibu",
    "…with Ayah's notebook, its key and Ibu's name"
  );
  ok(!r.video && r.live === null, "the camera stops once the code is found");
  await page.click('[data-act="book-join-cancel"]');

  // ---- a camera that won't open
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error("NotAllowedError"));
  });
  await page.click('[data-act="book-join-ask"]');
  await page.waitForTimeout(800);
  ok(
    (await page.isVisible("text=The camera didn’t open.")) &&
      (await page.isVisible("#book-code")) &&
      !(await page.isVisible("#book-video")),
    "a camera that doesn't open: says so, and asks for the code instead"
  );
  await page.click('[data-act="book-scan-close"]');

  // ---- Cancel stops the camera
  await page.evaluate(() => {
    delete (/** @type {any} */ (navigator.mediaDevices).getUserMedia);
  });
  await page.reload();
  await page.waitForTimeout(300);
  await settings(page);
  await page.evaluate(() => {
    /* a camera whose picture holds no QR: the scan keeps looking until Cancel */
    navigator.mediaDevices.getUserMedia = async () => {
      const c = document.createElement("canvas");
      c.width = c.height = 64;
      return /** @type {any} */ (c).captureStream(5);
    };
  });
  await page.click('[data-act="book-join-ask"]');
  await page.waitForTimeout(800);
  const live = await page.evaluate(() => !!BOOK_STREAM);
  await page.click('[data-act="book-scan-close"]');
  await page.waitForTimeout(400);
  ok(
    live && (await page.evaluate(() => BOOK_STREAM === null && !$("#pop").innerHTML)),
    "Cancel: the camera stops and the scan closes"
  );

  ok(
    !errors.length,
    "no page errors, nothing the Content-Security-Policy refused" + (errors.length ? ": " + errors.join(" | ") : "")
  );
  await browser.close();
  process.exit(fails ? 1 : 0);
})();
