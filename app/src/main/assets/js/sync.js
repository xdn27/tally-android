/*
 * sync.js — A shared notebook (docs/specs/sync.md): one notebook kept on several phones, each writing its own file in a
 * folder another app keeps in step. This file is the part with no screen and no bridge: versions (a hybrid logical
 * clock), finding what changed at each save (bookStamp), a phone's state as written to its file (bookOut), checking a
 * stored or read state (bookRead, bookIn) and merging states into one notebook (bookMerge), the same on every phone.
 *
 * The notebook itself (S) keeps its shape; what the sync needs is in S.sync, saved with it and left out of backups
 * (bookPlainJson). A balance fix set in a shared notebook also keeps what it was set to (`set`), what its phone knew
 * then (`knew`: the newest version it had from each phone) and the phone that made it (`mk`), so that a merge can count
 * in an entry its phone never saw (bookFixes, spec §4.2). Nothing here runs in a notebook that isn't shared.
 */
"use strict";

/* the lists that are shared, entity by entity; every one but the entries also shares its order */
const BOOK_KINDS = ["accounts", "types", "cats", "txns", "loans", "assets"];
const BOOK_ORDERED = ["accounts", "types", "cats", "loans", "assets"];
/* the settings the phones share (one entity, BOOK_SET), and the lists of hidden names, shared as a union */
const BOOK_SET = "set:shared";
const BOOK_SETTINGS = ["cur", "week", "clock"];
const BOOK_HIDDEN = ["hiddenPeople", "hiddenPayees", "hiddenUnits"];
const BOOK_ID = /^[A-Za-z0-9]{1,32}$/;
const HLC = /^\d{13}-\d{4}-[A-Za-z0-9]{1,32}$/;

/* the time a version starts from (ms); tests/e2e/68-sync.js sets its own, as a phone with its clock behind */
let bookNow = () => Date.now();
/* ---- versions: "<ms, 13 digits>-<counter, 4 digits>-<device>", compared as text ---- */
const hlcOf = (ms, n, dev) =>
  String(Math.max(0, Math.floor(ms))).padStart(13, "0") + "-" + String(n).padStart(4, "0") + "-" + dev;
const hlcParts = h => {
  const [ms, n] = String(h || "").split("-");
  return [+ms || 0, +n || 0];
};
/* a new version for this phone (y: S.sync): above every version it has seen, and at least the time now */
function hlcTick(y, now) {
  const [ms, n] = hlcParts(y.clock),
    h = now > ms ? hlcOf(now, 0, y.dev) : n < 9999 ? hlcOf(ms, n + 1, y.dev) : hlcOf(ms + 1, 0, y.dev);
  y.clock = h;
  return h;
}
/* the version just after h, from the same device: what a repair made in a merge gets, the same on every phone */
function hlcBump(h) {
  const [ms, n] = hlcParts(h),
    dev = String(h).split("-")[2] || "0";
  return n < 9999 ? hlcOf(ms, n + 1, dev) : hlcOf(ms + 1, 0, dev);
}
const hlcMax = (a, b) => (!a ? b : !b ? a : a > b ? a : b);

/* ---- what an entity is, as text: keys sorted, so two phones write the same text for the same thing ---- */
function bookText(v) {
  if (Array.isArray(v)) return "[" + v.map(bookText).join(",") + "]";
  if (v && typeof v === "object")
    return (
      "{" +
      Object.keys(v)
        .filter(k => v[k] !== undefined)
        .sort()
        .map(k => JSON.stringify(k) + ":" + bookText(v[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(v === undefined ? null : v);
}
/* a short hash of an entity (cyrb53): enough to tell whether it changed since the last save */
function bookHash(v) {
  const s = bookText(v);
  let h1 = 0xdeadbeef,
    h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/* the shared settings of notebook s, as one entity */
const bookSettings = s => Object.fromEntries(BOOK_SETTINGS.map(k => [k, s.settings[k]]));
/* a balance fix the person set, which keeps what it was set to: never a deleted account's other side or a move's record */
const bookFixable = t => t.type === "adjust" && !t.side && !t.movedFrom;
/* the newest version phone y had from each device (born: when each entity was first written), the fix's `knew` */
function bookKnew(y) {
  const k = {};
  [y.ver, y.gone].forEach(m =>
    Object.keys(m).forEach(key => {
      const [, by, born] = m[key];
      if (!k[by] || born > k[by]) k[by] = born;
    })
  );
  k[y.dev] = hlcMax(k[y.dev], y.clock);
  return k;
}

/* Makes notebook s a shared one, or this phone's share of one (book: {book, dev, name}): every entity gets a version
   from this phone. Returns s. */
function bookStart(s, book) {
  s.sync = {
    book: book.book,
    dev: book.dev,
    name: book.name,
    clock: "",
    ver: {},
    gone: {},
    order: {},
    base: {},
    members: {},
  };
  if (book.key) s.sync.key = book.key;
  bookStamp(s);
  return s;
}
/* Joins a shared notebook (spec §7.2) on phone notebook s, whose own lists are dropped (the caller backed them up
   first): its per-phone settings stay, its shared settings and empty lists lose to everything the others wrote (the
   oldest version there is), and the others' states (ins) are merged in. Returns bookMerge()'s result. */
function bookJoin(s, book, ins) {
  const zero = hlcOf(0, 0, "0");
  BOOK_KINDS.forEach(kind => (s[kind] = []));
  s.sync = {
    book: book.book,
    dev: book.dev,
    name: book.name,
    clock: "",
    ver: {},
    gone: {},
    order: {},
    base: {},
    members: {},
  };
  if (book.key) s.sync.key = book.key;
  s.sync.ver[BOOK_SET] = [zero, "0", zero];
  s.sync.base[BOOK_SET] = bookHash(bookSettings(s));
  BOOK_ORDERED.forEach(kind => (s.sync.order[kind] = [zero, []]));
  return bookMerge(s, ins);
}
/* Finds what changed in shared notebook s since its last stamp, and gives each change a new version: an entity whose
   text differs, one that is new, one that went (a tombstone, `gone`), a list in another order, the shared settings. A
   balance fix changed here first keeps what it is set to now and what this phone knows (bookFixes). Run by save().
   Returns how many changes it found. */
function bookStamp(s) {
  const now = bookNow();
  const y = s.sync,
    live = new Set(),
    pin = [];
  let n = 0;
  const mark = (k, hsh) => {
    const v = y.ver[k],
      g = y.gone[k],
      h = hlcTick(y, now);
    y.ver[k] = [h, v ? v[1] : g ? g[1] : y.dev, v ? v[2] : g ? g[2] : h];
    delete y.gone[k];
    y.base[k] = hsh;
    n++;
  };
  BOOK_KINDS.forEach(kind =>
    s[kind].forEach(x => {
      const k = kind + ":" + x.id;
      live.add(k);
      const hsh = bookHash(x);
      if (hsh === y.base[k] && y.ver[k]) return;
      mark(k, hsh);
      if (kind === "txns" && bookFixable(x)) pin.push(x);
    })
  );
  /* a fix changed here keeps what it is set to now, against all this phone knows now (this save's changes too) */
  if (pin.length) {
    const knew = bookKnew(y);
    pin.forEach(x => {
      x.set = fixFirst(x);
      x.knew = { ...knew };
      if (!x.mk) x.mk = y.dev;
      y.base["txns:" + x.id] = bookHash(x);
    });
  }
  Object.keys(y.ver).forEach(k => {
    if (k === BOOK_SET || live.has(k)) return;
    const [, by, born] = y.ver[k];
    y.gone[k] = [hlcTick(y, now), by, born];
    delete y.ver[k];
    delete y.base[k];
    n++;
  });
  const set = bookHash(bookSettings(s));
  if (set !== y.base[BOOK_SET] || !y.ver[BOOK_SET]) mark(BOOK_SET, set);
  /* an order gets a version only when the person moved something: an id added or gone changes no version, so it
     can't undo another phone's drag (bookOrder puts the new id last) */
  BOOK_ORDERED.forEach(kind => {
    const ids = s[kind].map(x => x.id),
      o = y.order[kind];
    if (o) {
      const has = new Set(ids),
        was = new Set(o[1]);
      if (bookText(o[1].filter(id => has.has(id))) === bookText(ids.filter(id => was.has(id)))) {
        y.order[kind] = [o[0], ids];
        return;
      }
    }
    y.order[kind] = [hlcTick(y, now), ids];
    n++;
  });
  y.members[y.dev] = { name: y.name, seen: y.clock };
  return n;
}

/* This phone's state as written to its file in the shared folder (before encryption): the shared lists, every version
   and tombstone, the orders, the shared settings and the hidden names. Read back by bookIn() on the other phones. */
function bookOut(s) {
  const y = s.sync,
    lists = {};
  BOOK_KINDS.forEach(kind => (lists[kind] = s[kind]));
  const hid = {};
  BOOK_HIDDEN.forEach(k => (hid[k] = s.settings[k] || []));
  return {
    tally: "state",
    format: 1,
    book: y.book,
    dev: y.dev,
    name: y.name,
    clock: y.clock,
    lists,
    ver: y.ver,
    gone: y.gone,
    order: y.order,
    set: bookSettings(s),
    hidden: hid,
    members: y.members,
  };
}

/* ---- checking what is stored or read ---- */
const bookObj = v => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
const bookVer = v => Array.isArray(v) && v.length === 3 && HLC.test(v[0]) && BOOK_ID.test(v[1]) && HLC.test(v[2]);
const bookKey = k => {
  const i = k.indexOf(":");
  return k === BOOK_SET || (BOOK_KINDS.includes(k.slice(0, i)) && /^[A-Za-z0-9-]{1,64}$/.test(k.slice(i + 1)));
};
/* the versions, tombstones and orders of a stored or read state, only those well formed */
function bookMaps(o) {
  const ver = {},
    gone = {},
    order = {},
    v = bookObj(o.ver) || {},
    g = bookObj(o.gone) || {},
    r = bookObj(o.order) || {};
  Object.keys(v).forEach(k => {
    if (bookKey(k) && bookVer(v[k])) ver[k] = v[k].slice();
  });
  Object.keys(g).forEach(k => {
    if (k !== BOOK_SET && bookKey(k) && bookVer(g[k]) && !ver[k]) gone[k] = g[k].slice();
  });
  BOOK_ORDERED.forEach(kind => {
    const x = r[kind];
    if (Array.isArray(x) && HLC.test(x[0]) && Array.isArray(x[1]))
      order[kind] = [x[0], x[1].filter(id => typeof id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(id))];
  });
  return { ver, gone, order };
}
/* S.sync as stored (migrate(o, true)): the sync data, or null when it isn't usable (the notebook is then not shared) */
function bookRead(o) {
  o = bookObj(o);
  if (!o || !BOOK_ID.test(o.book) || !BOOK_ID.test(o.dev) || !(o.clock === "" || HLC.test(o.clock))) return null;
  const base = {},
    b = bookObj(o.base) || {},
    members = {},
    m = bookObj(o.members) || {};
  Object.keys(b).forEach(k => {
    if (bookKey(k) && typeof b[k] === "string" && /^[a-z0-9]{1,12}$/.test(b[k])) base[k] = b[k];
  });
  Object.keys(m).forEach(d => {
    const x = bookObj(m[d]);
    if (BOOK_ID.test(d) && x && (x.seen === "" || HLC.test(x.seen)))
      members[d] = {
        name: typeof x.name === "string" ? x.name.slice(0, 40) : "",
        seen: x.seen,
        ...(x.out === 1 ? { out: 1 } : {}), // removed (spec §7.4): for good, on every phone
      };
  });
  return {
    book: o.book,
    dev: o.dev,
    name: typeof o.name === "string" ? o.name.slice(0, 40) : "",
    clock: o.clock,
    ...bookMaps(o),
    base,
    members,
    /* the notebook's key (bookfile.js), 32 bytes as base64url; none in a notebook shared by hand (book.js) */
    ...(typeof o.key === "string" && /^[A-Za-z0-9_-]{43}$/.test(o.key) ? { key: o.key } : {}),
  };
}
/* another phone's state as read from its file, checked: null when it isn't one of this notebook's */
function bookIn(o, book) {
  o = bookObj(o);
  if (
    !o ||
    o.tally !== "state" ||
    o.format !== 1 ||
    o.book !== book ||
    !BOOK_ID.test(o.dev) ||
    !(o.clock === "" || HLC.test(o.clock))
  )
    return null;
  const lists = {},
    l = bookObj(o.lists) || {},
    hid = {},
    hd = bookObj(o.hidden) || {};
  BOOK_KINDS.forEach(kind => (lists[kind] = (Array.isArray(l[kind]) ? l[kind] : []).filter(x => bookObj(x) && x.id)));
  BOOK_HIDDEN.forEach(k => (hid[k] = (Array.isArray(hd[k]) ? hd[k] : []).filter(v => typeof v === "string")));
  const r = bookRead({ book, dev: o.dev, name: o.name, clock: o.clock, members: o.members }) || { members: {} };
  return {
    book,
    dev: o.dev,
    name: typeof o.name === "string" ? o.name.slice(0, 40) : "",
    clock: o.clock,
    lists,
    ...bookMaps(o),
    set: bookObj(o.set) || {},
    hidden: hid,
    members: r.members,
  };
}

/* ---- merging ---- */
/* how entry t moves account id's money (0 when it doesn't touch it) */
function bookMoves(t, id) {
  if (t.account !== id && t.to !== id) return 0;
  const b = { [t.account]: 0 };
  if (t.to) b[t.to] = 0;
  applyEntry(b, t);
  return b[id] || 0;
}
/* Balance fixes after a merge (spec §4.2): a fix keeps what it was set to (`set`) against what its phone knew
   (`knew`). An entry counted before the fix's last save (an earlier ts) that its phone hadn't seen moved money the
   fix didn't know about, so the fix's first amount is what it was set to less that; its linked entries keep what
   they took. ver: each entry's [version, device, born]. Changes the fixes in s.txns. */
function bookFixes(s, ver) {
  s.txns.forEach(f => {
    if (f.type !== "adjust" || f.set == null || !f.knew) return;
    const at = f.steps && f.steps.length > 1 ? f.steps[f.steps.length - 1].ts : f.ts;
    let u = 0,
      k = 0;
    s.txns.forEach(t => {
      if (t.fromFix === f.id) k += +t.fixAmt || 0;
      if (t.fromFix2 === f.id) k += +t.fixAmt2 || 0;
      if (t === f || !(t.ts < at) || t.fromFix === f.id || t.fromFix2 === f.id) return;
      const v = ver["txns:" + t.id];
      if (!v || (f.knew[v[1]] && f.knew[v[1]] >= v[2])) return;
      u += bookMoves(t, f.account);
    });
    const old = fixFirst(f),
      first = rnd(f.set - u);
    if (first === old) return;
    if (f.steps && f.steps.length > 1) {
      const st = f.steps.slice(),
        i = st.length - 1;
      st[i] = { ts: st[i].ts, amount: rnd(st[i].amount + first - old) };
      f.steps = st;
    }
    k = rnd(k);
    f.amount = rnd(first - Math.sign(first || old) * k);
    if (k > 0) f.was = first;
    else delete f.was;
  });
  fixLinksCheck(s.txns); // a link that no longer holds ends; the fix keeps its amount
}
/* the order of a list after a merge (spec §5.4): the newest order, then the ids it doesn't name (added on another phone
   since) at the end, as the other orders have them (newest first), and any still left by id. live: the merged ids */
/* orders newest first; two of the same version, by their text, so every phone takes the same one */
const bookOrders = orders =>
  orders.slice().sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : bookText(a[1]) < bookText(b[1]) ? 1 : -1));
function bookOrder(orders, live) {
  const list = bookOrders(orders),
    out = [],
    put = new Set();
  list
    .map(o => o[1])
    .concat([[...live].sort()])
    .forEach(ids =>
      ids.forEach(id => {
        if (!live.has(id) || put.has(id)) return;
        out.push(id);
        put.add(id);
      })
    );
  return out;
}
/* Merges other phones' states (ins, as bookIn() gives them) into shared notebook s. Every phone that merges the same
   states gets the same notebook (spec §5): for each entity the newest version wins, whole, a tombstone too; an account, type, category or loan another entity still uses comes back from
   its newest copy (archived, or hidden); the result goes through migrate() and the fixes are worked out again
   (bookFixes); what that changes gets a version from what it changed (hlcBump), the same everywhere. s's own last
   changes are stamped first (bookStamp), and nothing else in s changes. Returns { s: the merged notebook, got:
   {device: new entries from it}, kept: [{kind, id, name}] (what came back), changed: whether it differs from s }. */
function bookMerge(s, ins) {
  bookStamp(s);
  const y = s.sync,
    srcs = [bookIn(bookOut(s), y.book)].concat(ins.filter(o => o && o.book === y.book && o.dev !== y.dev)),
    win = new Map(),
    lives = new Map(),
    better = (a, b) => !b || a.h > b.h || (a.h === b.h && bookHash(a.val) > bookHash(b.val));
  srcs.forEach(o => {
    BOOK_KINDS.forEach(kind =>
      o.lists[kind].forEach(x => {
        const k = kind + ":" + x.id,
          v = o.ver[k];
        if (!v) return;
        const c = { h: v[0], by: v[1], born: v[2], val: x };
        if (better(c, win.get(k))) win.set(k, c);
        if (better(c, lives.get(k))) lives.set(k, c);
      })
    );
    Object.keys(o.gone).forEach(k => {
      const [h, by, born] = o.gone[k],
        c = { h, by, born, val: null };
      if (better(c, win.get(k))) win.set(k, c);
    });
  });
  /* what other entities still use comes back (spec §5.2), with a loan's draws */
  const kept = [],
    liveOf = kind => [...win].filter(([k, c]) => c.val && k.startsWith(kind + ":")).map(([, c]) => c.val);
  const back = (kind, id) => {
    const k = kind + ":" + id,
      c = win.get(k),
      l = lives.get(k);
    if (!id || !c || c.val || !l) return false;
    const val = { ...l.val };
    if (kind === "accounts") val.archived = true;
    if (kind === "cats") val.hidden = true;
    win.set(k, { h: hlcBump(c.h), by: l.by, born: l.born, val });
    kept.push({ kind, id, name: val.name || val.person || "" });
    if (kind === "loans")
      [...lives].forEach(([tk, tc]) => {
        if (tk.startsWith("txns:") && tc.val.loan === id && tc.val.principal) back("txns", tc.val.id);
      });
    return true;
  };
  for (let again = true, i = 0; again && i < 5; i++) {
    again = false;
    liveOf("txns").forEach(t => {
      again = back("accounts", t.account) || again;
      if (t.type === "transfer") again = back("accounts", t.to) || again;
      if (t.type === "loan") again = back("loans", t.loan) || again;
      if (t.type === "expense" || t.type === "income") again = back("cats", t.cat) || again;
    });
    liveOf("loans").forEach(l => (again = back("accounts", l.account) || again));
    liveOf("accounts").forEach(a => (again = (!(a.type in TYPES) && back("types", a.type)) || again));
  }
  /* the shared settings: the newest; the hidden names: all of them */
  let set = /** @type {any} */ (null);
  srcs.forEach(o => {
    const v = o.ver[BOOK_SET];
    if (v && (!set || v[0] > set.v[0])) set = { v, val: o.set };
  });
  const settings = { ...s.settings, ...(set ? set.val : {}) };
  BOOK_HIDDEN.forEach(k => (settings[k] = [...new Set([].concat(...srcs.map(o => o.hidden[k] || [])))].sort()));
  /* a built-in category is deleted while its tombstone wins */
  settings.goneCats = CATS.filter(c => {
    const w = win.get("cats:" + c.id);
    return w && !w.val;
  }).map(c => c.id);
  const o = { v: s.v, settings };
  BOOK_KINDS.forEach(kind => {
    const vals = liveOf(kind);
    if (kind === "txns") o.txns = vals.sort((a, b) => (a.ts || 0) - (b.ts || 0) || (a.id < b.id ? -1 : 1));
    else {
      const by = new Map(vals.map(x => [x.id, x])),
        ids = bookOrder(srcs.map(x => x.order[kind]).filter(Boolean), new Set(by.keys()));
      o[kind] = ids.map(id => by.get(id));
    }
  });
  const n = migrate(JSON.parse(JSON.stringify(o)));
  const ver = {};
  win.forEach((c, k) => c.val && (ver[k] = [c.h, c.by, c.born]));
  bookFixes(n, ver);
  /* the sync data of the merged notebook: what migrate() or the fixes changed, made or dropped gets a version from
     what it was, so every phone gives it the same one */
  const z = {
    book: y.book,
    dev: y.dev,
    name: y.name,
    clock: srcs.reduce((h, x) => hlcMax(h, x.clock), y.clock),
    ver: {},
    gone: {},
    order: {},
    base: {},
    members: {},
  };
  if (y.key) z.key = y.key;
  const seen = new Set();
  BOOK_KINDS.forEach(kind =>
    n[kind].forEach(x => {
      const k = kind + ":" + x.id,
        c = win.get(k),
        hsh = bookHash(x);
      seen.add(k);
      z.ver[k] = !c
        ? [hlcOf(0, 0, "0"), "0", hlcOf(0, 0, "0")]
        : [hsh === bookHash(c.val) ? c.h : hlcBump(c.h), c.by, c.born];
      z.base[k] = hsh;
    })
  );
  win.forEach((c, k) => {
    if (seen.has(k)) return;
    z.gone[k] = [c.val ? hlcBump(c.h) : c.h, c.by, c.born];
  });
  BOOK_ORDERED.forEach(kind => {
    const ids = n[kind].map(x => x.id),
      w = bookOrders(srcs.map(x => x.order[kind]).filter(Boolean))[0];
    z.order[kind] = [w && bookText(w[1]) === bookText(ids) ? w[0] : hlcBump(w ? w[0] : hlcOf(0, 0, "0")), ids];
  });
  z.ver[BOOK_SET] = set ? set.v.slice() : [hlcOf(0, 0, "0"), "0", hlcOf(0, 0, "0")];
  z.base[BOOK_SET] = bookHash(bookSettings(n));
  srcs.forEach(x => {
    Object.keys(x.members).forEach(d => {
      const m = x.members[d];
      if (!z.members[d] || m.seen > z.members[d].seen) z.members[d] = { ...m };
    });
    z.members[x.dev] = { name: x.name, seen: hlcMax(x.clock, (z.members[x.dev] || {}).seen) };
  });
  z.members[y.dev] = { name: y.name, seen: z.clock };
  /* a phone removed on any phone stays removed (§7.4); this phone never marks itself */
  srcs.concat([y]).forEach(x =>
    Object.keys(x.members).forEach(d => {
      if (x.members[d].out && z.members[d] && d !== y.dev) z.members[d].out = 1;
    })
  );
  n.sync = z;
  /* what came: entries live now that weren't here, by the phone that wrote them */
  const had = new Set(s.txns.map(t => t.id)),
    got = {};
  n.txns.forEach(t => {
    if (had.has(t.id)) return;
    const by = (z.ver["txns:" + t.id] || [])[1];
    if (by) got[by] = (got[by] || 0) + 1;
  });
  const lists = x => bookText([BOOK_KINDS.map(kind => x[kind]), bookSettings(x), BOOK_HIDDEN.map(k => x.settings[k])]);
  return { s: n, got, kept, changed: lists(n) !== lists(s) };
}
/* the notebook's text for a backup or the auto backup's copy: S without its sync data, which is this phone's
   membership, not the notebook */
const bookPlainJson = () => {
  const plain = /** @type {any} */ ({ ...S });
  delete plain.sync;
  return JSON.stringify(plain);
};
