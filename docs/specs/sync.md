# Shared notebook: one notebook on several phones

Status: Draft (2026-12-19), for the maintainer's review. Built so far: the merge, the stamps and the fixes
(`js/sync.js`, tests/e2e/68-sync.js); a test panel in Settings of test builds (`js/book.js`, 69); encryption (`js/bookfile.js`);
the QR, drawn and scanned in the page (`js/vendor/`, 71); Settings → Shared notebook in every language (§7, `book.*`
keys). A shared folder was built too, then replaced by the home Wi-Fi (§6, 2026-12-19). All of §7 is built. Where the build changed the draft, a dated note says so. Not on the roadmap yet: the roadmap lists "Live
sync between several phones" under *Not planned* because it would need an account, a server or internet access. This
design needs none of them, so that line and the decision of 2026-12-12 (docs/decisions.md) need the maintainer's word
before work starts.

Decided so far (docs/decisions.md, 2026-12-19): a shared notebook is made and joined by QR; joining backs up the
phone's own notebook first and then takes the shared one; the QR is scanned with the camera inside the page.

## 1 · What it is

1. Two to eight phones, say a family, keep **one notebook**. Anyone can write in it. Each phone sees what the others
   wrote as soon as both are on the same Wi-Fi with Tally open, within a second or two.
2. **Setting it up is one QR scan.** No folder, no other app, no account and no server. (2026-12-19: the maintainer
   found the shared folder of the first design too hard for a family, docs/decisions.md; it is replaced by §6.)
3. **Tally never goes on the internet.** It asks for Android's Internet permission again, which any network use needs,
   home Wi-Fi included, and only talks to the notebook's own phones on the local network. What they swap is encrypted
   with the notebook's key, which only travels in the QR.
4. A notebook that is not shared works exactly as today. Nothing in this spec changes what it saves or how it counts.

Not in the first version: merging two notebooks that were kept apart, sharing only some accounts, "view only" members,
sync over Bluetooth, and sync between phones that are never on the same network.

## 2 · Words

- **Shared notebook:** a notebook with sync turned on. It has an id and a 256-bit key.
- **Member:** one phone in it, with a random device id and a name typed at join ("Ibu's phone").
- **Member state:** what one phone sends the others (§6.2): its whole shared state, sealed. A phone only ever sends
  its own.
- **Version:** a hybrid logical clock (HLC) stamp, `"<ms>-<counter>-<device>"`, compared as a tuple. It is never lower
  than any version the phone has seen, so a phone whose clock is wrong still orders its changes after what it read.

## 3 · What is shared and what stays on each phone

| Shared (synced) | Per phone (never synced) |
| --- | --- |
| `accounts`, `types`, `cats`, `txns`, `loans`, `assets` | `theme`, `haptics`, `hapticLevel`, `donut`, `hide`, `home` |
| the order of each list above (§5.4) | `remind`, `backup`, `backupAsk`, `savedBackup`, `lastCheck` |
| `settings.cur` (main currency) | `chipOrder` (Home's chips), `lastAcc`, `lastAccIn`, `dragTip` |
| `settings.week`, `settings.clock` | `customCols`, `hiddenCols`, `hiddenTypes`, `searchArch` |
| `hiddenPeople`, `hiddenPayees`, `hiddenUnits` (union, §5.3) | history search's recent searches (already never in `S`) |

`settings.goneCats` is not synced as a list: it follows the categories' own tombstones.

## 4 · Saved data

### 4.1 Sync metadata: `S.sync`

The metadata is kept inside `S` so that it is saved in the same write as the data, and so the shell's copy
(`SavedCopy.java`) and `loadState()`'s newest-copy rule cover it too. If the metadata could be lost while the data stayed,
the next save would stamp every entity as new and overwrite other members' newer changes.

```js
S.sync = {
  book: "…",            // notebook id ([A-Za-z0-9-]{16})
  dev: "…",             // this phone's device id
  name: "Ibu's phone",  // this member's name
  clock: "…",           // the highest version seen or made here (HLC)
  ver: { [kind + ":" + id]: ["<hlc>", "<by>", "<born>"] }, // each entity's version, the device that first wrote it
                                                         // and when (born: its first version)
  gone: { [kind + ":" + id]: ["<hlc>", "<by>", "<born>"] }, // tombstones
  order: { [kind]: ["<hlc>", [ids…]] },           // each list's order
  base: { [kind + ":" + id]: "<hash>" },          // what each entity was at the last stamp, to find changes (§4.3)
  members: { [dev]: { name, seen: "<hlc>" } },    // who has written, and the newest version read from each
}
```

- `migrate()` keeps `S.sync` only when it is well formed, and checks every id with `sid()`.
- **Never in a backup or the CSV.** Save backup and the auto backup's copy write the notebook without it
  (`bookPlainJson()`), and `migrate()` keeps it only from the notebook's own saved data (`migrate(o, true)`, from
  `readNotebook()`), never from a file being restored. A backup is a copy of the notebook, not a membership. Restoring
  a backup into a shared notebook keeps the notebook shared: what the backup holds reaches the others as changes.
- (2026-12-19, built) A tombstone keeps no value. When something still uses a deleted entity (§5.2), its newest live
  copy comes from the phone that still had it, which is always the phone that used it.
- (2026-12-19, built) The key **is** in `S.sync.key` (base64url). The draft had the shell keep it wrapped by the
  Android Keystore, but the key only guards what the phones swap: on the phone it sits beside the notebook it
  opens, which the app's own storage already holds in the clear. It never goes in a backup (`bookPlainJson()`) nor in
  what a phone sends (`bookOut()` lists what it sends). For the security review.

### 4.2 Balance fixes keep what they were set to, and what their phone knew

This is needed so that fixes add up when several phones write. Today a fix stores only the difference
(`saveFix()`: `d = val − balances()[id]`), worked out from the entries this phone knew at that moment. When another
phone's entry arrives later, the difference is wrong. For example, cash holds 100. Phone A writes a 50 expense. Phone
B, not yet seeing it, counts 50 in the wallet and saves a fix of −50. After sync the wallet shows 0, not 50.

(2026-12-19, built: replaces the draft's `target`, the balance the person typed. Working a fix out again from that
would make a fix absorb every later edit of an older entry, also on the phone that made it, which today it doesn't.)

1. In a shared notebook, a fix that changed on this phone gets three fields at the next stamp (§4.3):
   - **`set`**: its first amount as it stands now (`fixFirst()`);
   - **`knew`**: what this phone knew then, the newest `born` it had from each device (`bookKnew()`);
   - **`mk`**: the phone that made it (kept when another phone edits it).
2. After every merge (`bookFixes()`), each fix with `set` and `knew` has its first amount worked out again: `set`
   less what the entries moved on its account that its phone **didn't know** (their `born` newer than `knew` has for
   their device) and that were written before the fix's last save (`ts` earlier than its last step's). Its linked
   entries keep what they took, so `amount` follows, and a fix saved in steps changes its last step.
3. On the phone that made it, nothing changes: every entry it knew is left out, by definition. An older entry edited
   later still changes the balance, as today, and a backdated entry written after the fix changes it only when the
   person takes it out of the fix (`fixApply`).
4. A fix of a deleted account's other side (`side`) and a move's record (`movedFrom`) get none of the three.
5. **One fix per account per day, per phone:** `fixFoldDays` folds only fixes with the same `mk`, and "Doesn't match?"
   folds a new fix only into this phone's fix of the day (or one from before sharing). Two phones fixing the same
   account the same day keep a fix each; the later comes to what the earlier didn't explain (tests/e2e/68-sync.js, 9).
6. `migrate()` keeps the three when well formed. An older Tally drops them, and that is safe: the amount it keeps is
   right for what it knows. Only a shared notebook has them, so the data version moves (to 9, or the next number free
   after #55) when the first version that can share is released, not before.
7. Clock skew between phones can put an entry on the wrong side of a fix's `ts`. The first version accepts this,
   because a fix is set by hand against real money. If it happens, the person sets the fix again.

### 4.3 Finding changes: at `save()`

Every change already goes through `save()`: forms, Undo, `applyNativeActions()`, quick add. So no mutation site
changes. In a shared notebook, `save()` first runs `stamp()`:

1. For each entity in each shared list, hash its JSON (keys sorted). If the hash differs from `base`, it gets a new
   version and `base` takes the new hash.
2. An id in `base` that is no longer in its list becomes a tombstone in `gone` with its last value, and leaves
   `base` and `ver`.
3. A list whose ids are in a different order than `order` gets a new order version. (2026-12-19, built: only when
   ids it already had moved; an id added or gone changes the stored list but not its version, so adding an account
   can't undo another phone's drag.)
4. The shared settings (§3) are one entity, `settings:shared`.

A JSON stringify of each entity is quick: a notebook of 20 000 entries hashes in well under 100 ms on a mid phone. That
is to be measured, and if needed only the lists a change touched are compared.

## 5 · Merging

Merging is a **pure function** in its own file, `js/sync.js`: `merge(local, ...memberStates) → state`. It touches no
DOM and no bridge, so it is tested on its own (§10).

### 5.1 One entity

- Each entity is compared by its version: the higher one wins, whole. If a version is equal, the content is equal.
- A tombstone and a live copy are compared the same way: a delete wins over older edits, and an edit made after the
  delete brings the entity back.
- Whole-entity wins mean that, if two people edit the same entry at the same time (one the note, one the amount), one
  edit is lost. This is accepted in the first version because it is rare with a family's notebook. If it comes up in
  practice, merging field by field is the next step.

### 5.2 References win over deletes

`migrate()` drops an entry whose account is gone (`okAcc`) and a loan without an account. After sync that would lose
data without a word: one phone deletes an account while another writes in it. So, before the repair step:

1. An account, type, category or loan that is a tombstone but still used by a live entity comes back from its
   tombstone's value: an account and a category come back **archived** or **hidden**, so nothing moves on screen.
   This counts as a new change, and the merge message says so (§7.3).
2. A deleted loan (`deleteEntries` removes a loan when its last draw goes) whose payment arrives from another phone
   comes back the same way.

### 5.3 Shared settings and lists

- `settings:shared` is one entity, and the newer one wins.
- `hiddenPeople`, `hiddenPayees` and `hiddenUnits` are merged as a union. Showing a hidden name again on one phone
  only shows it there until the next merge. This is accepted, because a name hidden by mistake comes back from Settings.

### 5.4 Order

Each list's order (`accounts` as dragged in Assets, `cats` as on the ring, …) is one entity per list. The newer order
wins (two of the same version: by their text, so every phone takes the same). Ids it doesn't name, added elsewhere
since, come at the end, as a new account does on one phone. (2026-12-19, built: the draft put them after the id
before them, which put a new account in the middle of the list.)

### 5.5 Repair, the same on every phone

After the entities are merged, the state goes through `migrate()`, which already keeps fee links (`feeOf`/`feeId`) in
pairs, folds one fix per account per day (`fixFoldDays`) and checks fix links (`fixLinksCheck`). Then §4.2 runs
again for the fixes. Every repair must give **the same result on every phone from the same merged data**, so that
phones agree without passing changes back and forth:

- `fixFoldDays` keeps the oldest fix by `ts`; the merge hands `migrate()` the entries sorted by `(ts, id)`, so a tie
  folds the same way everywhere.
- `uniq()` gives a repeated id a fresh random one. In a merged notebook that must not happen. Ids are already unique
  across phones (`newId()`: 7 random base-36 characters and the time), and a repeat in merge input is a bug for the
  tests to catch.

What the repair changes is stamped at the next `save()` like any change. Since every phone repairs the same way, the
copies agree and the stamps stop.

### 5.6 Undo, forms and native actions

- A merge that changes anything calls `dropUndo()` first, as `applyNativeActions()` does. `withUndo`'s snapshot holds
  whole lists, so an Undo after a merge would take other phones' entries out.
- A merge waits while a sheet or dialog is open. It runs when that closes, so an open form never shows an entry that
  changed under it. Saving an edit to an entry another phone deleted brings it back (§5.1).
- `applyNativeActions()` (+1 day from a notification) saves through `save()`, so it is stamped like any change.

## 6 · Over the home Wi-Fi

(2026-12-19) In place of the shared folder of the first design. What a phone sends is what it would have written to
its file there: its whole shared state, sealed (§6.2). Only the way it travels changed.

### 6.1 Finding each other

- While Tally is in front with a shared notebook, the shell listens on a TCP port (53340, else any free one) and
  announces it with Android's own service discovery (`NsdManager`, mDNS on the local network; no Google service), type
  `_tally._tcp`, named `tally-<tag>-<device id>`. The tag is the first 12 characters of
  `base64url(SHA-256("tally lan " + key))`: phones of the same notebook recognise each other, while anyone else on the
  network sees neither the notebook's id nor whose it is.
- It also looks for that type, and talks to every phone with the same tag.
- Many home routers let mDNS through badly. So each phone also remembers the address it last reached each other phone
  at, and tries it first; and the QR carries the showing phone's address (§8), so joining works with no discovery.
- When Tally goes to the background it stops listening and announcing. (Later, §6.4.)

### 6.2 Swapping

1. A swap is one TCP connection: the phone that connects sends its sealed state, the other answers with its own, and
   the connection closes. Each is a 4-byte length and then the JSON envelope of §6.3; anything over 16 MB, or slower
   than 10 s, ends it. The shell never reads inside an envelope beyond checking that it names the same notebook.
2. A phone swaps with every phone it knows: when it finds one, when Tally comes to the front, 3 s after a `save()`,
   every 60 s while open, and from "Sync now". Since each state carries the whole notebook, a third phone's entries
   pass on through whichever phone met it last.
3. The page opens and merges what came (§5), as for a file. A state from another notebook, or sealed with another key,
   does not open and is dropped.
4. A joining phone has no state yet: it sends `{"tally":"hello","book":…}` and only listens to the answer.

### 6.3 Encryption

- AES-256-GCM through Web Crypto in the page, the key 32 random bytes made when the notebook is created.
- Each envelope uses a fresh random 12-byte IV. The additional data is `book + ":" + device`, so an envelope passed off
  as another phone's, or from another notebook, fails to open.
- Envelope: `{"tally":"member","format":1,"book":"…","dev":"…","iv":"<b64>","data":"<b64>"}`.
- To be settled in the security review shared with #42 (docs/specs/42-protected-backups.md).
- A phone swaps even when nothing changed (that is how it learns the other's news), but merges and saves only what
  changed.

### 6.4 Meeting in the background

With Tally open, a change goes at once. With it closed, phones still meet: at each quarter hour (:00, :15, :30, :45,
the same instant everywhere) every phone of a notebook wakes on an exact alarm (`LanAlarm`, the alarms reminders use)
and, on Wi-Fi, listens, announces and tries the phones it knows for 8 seconds (`LanSync.meet`), each at most once a
meeting. Phones' clocks agree to about a second, so their 8 seconds overlap; a phone with Tally open listens anyway.

- **What it hands**: its last sealed state, which the page gives the shell after every change and which is kept in a
  file, so a meeting in a fresh process has it. The shell still opens nothing.
- **What comes**: kept in an inbox, the latest state per phone, in place of that phone's earlier one. The page takes it
  as Tally opens (`bookUp`) and merges it then, with the usual "1 new entry from Ibu". So Ibu's entry reaches Ayah's
  phone while both are in pockets, and shows when he opens Tally, even with her phone gone.
- **Not passed on**: a closed phone hands only its own state. With three phones, Ibu's change reaches Kakak through
  Ayah only after Ayah opens Tally (or straight from Ibu at the next meeting).
- **Held back**: a battery-optimised Tally may have its alarm delayed and its network cut while the phone sleeps
  (Doze), and an alarm that isn't exact misses the others' 8 seconds. Settings → Shared notebook then shows "Sync while
  Tally is closed" with Allow (Android's battery popup, the one reminders use). Allowing it also allows exact alarms.
- **Cost**: 8 seconds of Wi-Fi in 15 minutes, on a phone that is on Wi-Fi with a shared notebook, and nothing else.
- Re-armed after a reboot, an app update or a clock change (`BootReceiver`); cancelled by Leave.

### 6.5 Built (2026-12-19)

`LanSync.java` (LanSyncTest: swaps over the loopback with real sockets, a hello, another notebook, frames too big or
cut short), `js/bookfile.js` and `js/book.js` (tests/e2e/70: phones on a network kept in Node). On Android 17's emulator
a stand-in phone on the host swapped with Tally through `adb forward`: a hello got Ayah's sealed state, another
notebook's hello got nothing, and a sealed state from "Ibu (Wi-Fi)" was merged ("1 new entry from Ibu (Wi-Fi)"). Still
to try: discovery between two real phones on a home router (two emulators can't see each other's mDNS). A Mi 9 on the
home Wi-Fi joined the emulator's notebook through the laptop (socat to `adb forward`) and swapped both ways. The
quarter-hour meeting, on the emulator with Tally in the background and a stand-in phone on the laptop: the alarm went
at 14:30:00 to the second, the swap brought "Dari latar" into the inbox, the 14:45 alarm was set, and opening Tally
merged it ("1 new entry from Ibu (latar)").

## 7 · Screens

Settings gets a section **Shared notebook**, after Your data.

### 7.1 Make a shared notebook

1. "Share this notebook" explains in two lines that phones on the same Wi-Fi keep it in step by themselves, and that
   everyone with the QR can read and write it.
2. The person types this phone's name (suggested: the phone's own name) and taps Share.
3. Tally makes the id and key, starts listening (§6.1) and shows **"Add a phone"** at once.
4. **Add a phone** shows the QR behind a "Show QR" button, with the warning "Anyone who sees this code can open your
   notebook." Under it is "Copy code instead", which copies the same text for a phone that can't scan.

### 7.2 Join

1. "Join a shared notebook" opens the camera inside the page (§8) with a frame and "Point at the QR on the other
   phone", and "Type the code instead" below.
2. When the code is read, Tally says "Connecting to Ayah…" and reaches the showing phone at the address in the QR, else
   through discovery (§6.1). If nothing answers within 20 s: "Can't reach Ayah. Keep Tally open on it, on the same
   Wi-Fi", with Try again.
3. Once the notebook arrived (and opened with the key), if this phone has data, Tally says "Your own notebook will be
   saved as a backup file, then replaced", with Join and Cancel. The backup is the usual backup file (`saveBackup`).
4. Tally merges what came, swaps back its own state and opens Home with "You joined the shared notebook".

### 7.3 Every day

- After a merge that brought something, the snackbar says "3 new entries from Ibu's phone" (plural keys, one key per
  case, as docs/decisions.md 2026-11-07 asks). If §5.2 brought something back: "Kept Cash: Ibu's phone wrote in it".
- History: an opened entry shows "Written on Ibu's phone" (from `ver[…][1]`). Filters get **Written by** while the
  notebook has two members or more. The row itself stays as it is (docs/design.md §12: short texts).
  (2026-12-19, built) "Written by Ibu", quietly under the entry's buttons (spending, income and transfers). The
  filter is a row of the Filters sheet, last, each phone with its count, the one with most entries first; picked, it
  is a chip "Written by Ibu" like the others. An entry made before the notebook was shared is the sharing phone's.
- Settings → Shared notebook lists the members, each with the time of its last change, then "Sync now".
- Off Wi-Fi, Settings says "Connect to Wi-Fi to sync". The notebook keeps working on this phone in the meantime, and
  what was written meanwhile goes out at the next swap.

(2026-12-19, built) The section shows only with a shell that can sync (`canBook()`); passing files by hand stays a
test-build panel. Share asks for this phone's name, suggesting the phone's own (Settings → About phone,
else its model, `Android.phoneName`). Join opens the camera at once; with no camera, or none allowed, it says so and
asks for the code in the same dialog. The phones are listed this one first, each with the time of its last change.

### 7.4 Leave, and remove a member

- **Leave** keeps this phone's copy as a notebook of its own, deletes this phone's member file and ends sync here.
- **Remove a member** can only be done by **changing the key**. There is no server to shut anyone out, so a removed
  phone keeps what it already has. The phone that removes makes a new key, writes its file with it and shows a new QR,
  and the other members scan it again. Until they do, they see "This notebook's code changed: scan the new QR". The
  removed member's file is ignored from then on, by device id.
- (2026-12-19, built) Each other phone in Settings' list has **Remove**: asked first ("Remove Ibu? Ibu's phone keeps
  what it already has, but gets nothing new…"), then the notebook gets a new key (so a new tag, §6.1), the phone is
  marked out in `S.sync.members[dev].out` and its address forgotten (`Android.lanForget`), and the new QR shows at
  once. The mark spreads with the merge and stays for good on every phone (`bookMerge`), and a state from a phone
  marked out isn't opened. A phone still on the old key learns of it from the envelope's `kt`, the new key's tag:
  Settings then says "Ayah changed this notebook's code. Scan its new QR to keep syncing." with **Scan the new QR**,
  which takes the same notebook's code without a name and only puts the new key in (`bookRekey`). For the security
  review: `kt` isn't covered by the encryption, so a phone of the network could make that notice show; it can't do
  more, since the key itself only comes from the QR.

## 8 · The camera and the QR inside the page

- **Showing:** the QR is drawn in the page with `qrcode-generator` (MIT), added to `js/vendor/` and to
  THIRD_PARTY_NOTICES.md. (2026-12-19, built: both libraries are loaded only when a QR is drawn or scanned, not with
  the page; jsQR alone is 257 KB.) The text is `tally1:<book>:<key, base64url>:<name>`, about 80 characters, version 5 at
  level M. (2026-12-19, Wi-Fi) Then `:<IPv4>:<port>` of the showing phone when it is on Wi-Fi, so the joining phone
  reaches it without discovery; a code without them still joins, through discovery.
- **Scanning:** `navigator.mediaDevices.getUserMedia({video: {facingMode: "environment"}})` into a `<video>`. Every
  few frames are drawn to a canvas and read with `jsQR` (Apache-2.0, added to `js/`, its license already in
  LICENSES/).
- **Shell:** `AndroidManifest.xml` gets `CAMERA`, and `<uses-feature android:name="android.hardware.camera"
  android:required="false" />` so that tablets without a camera can still install it. `MainActivity` sets a
  `WebChromeClient` whose `onPermissionRequest` grants only `RESOURCE_VIDEO_CAPTURE`, only to the app's own origin, and
  only after the person allows `CAMERA` when Android asks. The camera is never asked for anywhere else.
- **Check on WebView 87:** `getUserMedia` on `appassets.androidplatform.net`, and whether the page's CSP
  (`default-src 'none'`) allows a `MediaStream` in `srcObject`. If not, add `media-src 'self' blob: mediastream:`.
  (2026-12-19: in Chromium the CSP as it stands lets it through: tests/e2e/71 scans a QR from a fake camera with no
  CSP report. Then on Android 17's emulator (API 37, its own WebView): Android's camera prompt came, and the page got
  the camera's 480×640 picture with the CSP as it stands. Still to try: a real scan between two real phones.)
- README's permission table gets a Camera row: "only to scan a shared notebook's QR, when you join one".

## 9 · Which networks work

To be checked on real phones: a home router (mDNS through, then not), a phone's hotspot (the others join it), guest
networks that keep phones apart (expected not to work: Settings says the phones can't see each other), and MIUI's
battery saver.

## 10 · Tests

`js/sync.js` gets unit tests in the e2e harness (page loaded, no UI): each case builds two or three member states,
merges them and checks the result **and** that merging in any order gives the same result. (2026-12-19: 1–11, 13 and
14 are in tests/e2e/68-sync.js, with joining and `save()`; 12 comes with the screens, 15 and 16 with the files.)

1. Two phones each add entries offline. After merging, both have all of them and the balances are equal.
2. The fix example in §4.2: wallet 100, A spends 50, B fixes to 50 → balance 50, and the fix is 0.
3. A fix with steps (folded twice that day), with an entry from another phone before the first step.
4. A backdated entry written after a fix, taken out of it (`fixApply`), and one not taken out: as on one phone.
5. Same entry edited on two phones: the newer version wins whole. A delete against an older edit: deleted. An edit
   after a delete: back.
6. An account deleted on A while B writes in it: the account comes back archived, and nothing is dropped.
7. A charge and its purchase (`feeOf`/`feeId`) arriving at different times stay paired once both are in.
8. A loan's last draw deleted on A while B records a payment: the loan comes back with both.
9. Two phones make a fix on the same account and day: a fix each, the later at what the earlier didn't explain, the
   same on both, with no back and forth after.
10. Order: A drags the accounts, B adds one. A's order wins and B's account comes last.
11. Clocks: B's clock is a day behind. Its new changes still win over what it read (HLC).
12. Undo after a merge is gone, so the other phone's entries stay.
13. Stamping: a save that changes nothing stamps nothing, and a merge that brings nothing writes nothing.
14. `migrate()` keeps a good `S.sync` and a fix's `set`, `knew` and `mk`, and drops broken ones. A backup never holds `S.sync`.
15. Encryption: a file from another notebook, another member's name or with a changed byte fails to open, and the
    notebook is left as it was.
16. Size: 20 000 entries, stamped and merged within a time budget to be set on a mid phone.

Shell (Robolectric): `syncWrite` goes through the temporary file. `syncList` skips conflict copies.
`onPermissionRequest` grants only video and only to the app's origin.

## 11 · Order of work

1. This spec reviewed. The roadmap and decisions updated.
2. `js/sync.js` with tests 1–13, and the fixes' `set`, `knew`, `mk` (§4.2) with test 14. Nothing on screen yet.
3. Exchange by file through Android's Share, hidden behind a developer switch, to try the merge on real phones.
   (2026-12-19, built: Settings → "Shared notebook (test)", shown only when the version ends in "-dev", as every test
   build's does: Share this notebook, Save my file (Android's save dialog; send it on with any app), Merge a file and
   Join from a file (the restore picker), Leave. Its texts are English only and not in the catalogues, since the panel
   goes when step 4's screens come. Joining with data here saves a backup first and joins only once it is saved.)
4. Encryption, QR and camera, and the screens in §7 (built, with the shared folder, 2026-12-19). Then the folder
   replaced by the home Wi-Fi (§6). Security review together with #42.
5. Released after 1.9.0 (protected backups), since it shares the key handling and the review.

## 12 · Open questions

- Is the HLC stamp enough as "who wrote it", or should an entry also record who **last** edited it?
- How many members, at most: eight is a guess.
- Tombstones are kept forever (id, version and last value). Do they need trimming after a year? A phone that was away
  longer than that would bring deleted entries back.
- Should a member's name sync to the others when it is renamed? (Proposed: yes, in its member file.)
- Should the first version show a per-phone total ("Ibu spent this month …")? (Proposed: no. Filters → Written by is
  enough.)
- ~~Delete all data in a shared notebook~~ (2026-12-19, settled and built): it asks "Leave the shared notebook?"
  first ("…deletes it on this phone only, and this phone leaves the shared notebook. The other phones keep it as it
  is.", Cancel | Continue), then the usual backup questions. Deleting leaves the way Leave does (`bookDrop()`): the
  shell stops swapping and forgets the notebook, its last state and the other phones. Before, the page dropped
  `S.sync` while the shell went on handing the old state at every meeting.
