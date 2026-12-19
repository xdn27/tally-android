package app.tally.expenses;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.content.Context;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.io.File;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.json.JSONArray;

/**
 * Two phones' LanSync on this machine's loopback, with real sockets (docs/specs/sync.md §6.2): a swap carries each
 * phone's state to the other; a joining phone's hello gets the notebook without handing anything on; another
 * notebook's phone gets nothing; and frames too big or cut short end the connection. At a quarter hour's meeting
 * (§6.4) phones whose Tally is closed swap too, into an inbox the page takes, with what was kept across a restart.
 */
@RunWith(RobolectricTestRunner.class)
public class LanSyncTest {
    private static final String TAG = "abcdefABCDEF", BOOK = "BOOK1";
    private Context ctx;
    private LanSync a, b;
    private final List<String> gotA = new CopyOnWriteArrayList<>(), gotB = new CopyOnWriteArrayList<>();

    private static String state(String dev, String book) { return state(dev, book, "x"); }

    private static String state(String dev, String book, String iv) {
        return "{\"tally\":\"member\",\"format\":1,\"book\":\"" + book + "\",\"dev\":\"" + dev + "\",\"iv\":\"" + iv
                + "\",\"data\":\"y\"}";
    }

    /** One meeting, waited for. */
    private static void meet(LanSync l) throws InterruptedException {
        CountDownLatch done = new CountDownLatch(1);
        l.meet(done::countDown);
        assertTrue(done.await(LanSync.MEET + 5000, TimeUnit.MILLISECONDS));
    }

    private static List<String> inbox(LanSync l) throws Exception {
        JSONArray a = new JSONArray(l.take());
        List<String> out = new java.util.ArrayList<>();
        for (int i = 0; i < a.length(); i++) out.add(a.getString(i));
        return out;
    }

    @Before
    public void setUp() {
        ctx = RuntimeEnvironment.getApplication();
        a = new LanSync(ctx, "a");
        b = new LanSync(ctx, "b");
        a.assumeWifi = b.assumeWifi = true;
        a.sinkTo(gotA::add);
        b.sinkTo(gotB::add);
    }

    @After
    public void tearDown() {
        a.stop(true);
        b.stop(true);
    }

    private static void waitFor(List<String> l, int n) throws InterruptedException {
        for (int i = 0; i < 100 && l.size() < n; i++) Thread.sleep(50);
    }

    @Test
    public void aSwapCarriesEachPhonesStateToTheOther() throws Exception {
        a.start(TAG, "AYAH", BOOK);
        a.offer(state("AYAH", BOOK));
        a.resume();
        assertTrue(a.port() > 0);
        b.start(TAG, "IBU", BOOK);
        b.offer(state("IBU", BOOK));
        b.resume();
        b.reach("127.0.0.1", a.port());
        waitFor(gotA, 1);
        waitFor(gotB, 1);
        assertEquals(List.of(state("IBU", BOOK)), gotA);
        assertEquals(List.of(state("AYAH", BOOK)), gotB);
        assertEquals(a.port(), b.peers().get("AYAH").getPort()); // remembered, tried first next time
        b.syncAll();
        waitFor(gotB, 2);
        assertEquals(2, gotB.size());
    }

    @Test
    public void aJoiningPhonesHelloGetsTheNotebookAndHandsNothingOn() throws Exception {
        a.start(TAG, "AYAH", BOOK);
        a.offer(state("AYAH", BOOK));
        a.resume();
        b.start(TAG, "IBU", BOOK); // no state of its own yet
        b.resume();
        b.reach("127.0.0.1", a.port());
        waitFor(gotB, 1);
        Thread.sleep(200);
        assertEquals(List.of(state("AYAH", BOOK)), gotB);
        assertTrue(gotA.isEmpty());
    }

    @Test
    public void anotherNotebooksPhoneGetsNothing() throws Exception {
        a.start(TAG, "AYAH", BOOK);
        a.offer(state("AYAH", BOOK));
        a.resume();
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress("127.0.0.1", a.port()), 2000);
            s.setSoTimeout(2000);
            LanSync.write(s.getOutputStream(), state("ZED", "OTHER"));
            try {
                LanSync.read(s.getInputStream());
                fail("answered another notebook");
            } catch (IOException expected) { }
        }
        Thread.sleep(200);
        assertTrue(gotA.isEmpty());
    }

    @Test
    public void notListeningOnceInTheBackgroundOrLeft() {
        a.start(TAG, "AYAH", BOOK);
        a.resume();
        assertTrue(a.port() > 0);
        a.pause();
        assertEquals(0, a.port());
        a.resume();
        assertTrue(a.port() > 0);
        a.stop(true);
        assertEquals(0, a.port());
        a.resume();
        assertEquals(0, a.port()); // no notebook: nothing to listen for
    }

    @Test
    public void refusesWhatIsntANotebooksPhone() {
        a.start("short", "AYAH", BOOK); // not a tag
        a.resume();
        assertEquals(0, a.port());
        assertEquals("AYAH", LanSync.accept(state("AYAH", BOOK), BOOK));
        assertNull(LanSync.accept(state("AYAH", "OTHER"), BOOK));
        assertNull(LanSync.accept(LanSync.hello(BOOK), BOOK));
        assertNull(LanSync.accept("not json", BOOK));
        assertNull(LanSync.accept(state("../x", BOOK), BOOK));
    }

    @Test
    public void phonesWithTallyClosedSwapAtAMeetingIntoTheInbox() throws Exception {
        a.start(TAG, "AYAH", BOOK);
        a.offer(state("AYAH", BOOK));
        b.start(TAG, "IBU", BOOK);
        b.offer(state("IBU", BOOK, "1"));
        Thread.sleep(300);
        CountDownLatch aDone = new CountDownLatch(1);
        a.meet(aDone::countDown); // both phones wake at the quarter hour
        assertTrue(a.port() > 0);
        b.peers().put("AYAH", new InetSocketAddress("127.0.0.1", a.port()));
        meet(b);
        assertTrue(aDone.await(LanSync.MEET + 5000, TimeUnit.MILLISECONDS));
        assertEquals(0, a.port()); // asleep again
        assertTrue(gotA.isEmpty() && gotB.isEmpty()); // nothing to a page that isn't there
        assertEquals(List.of(state("IBU", BOOK, "1")), inbox(a));
        assertEquals(List.of(state("AYAH", BOOK)), inbox(b));
        assertTrue(inbox(a).isEmpty()); // taken

        b.offer(state("IBU", BOOK, "2"));
        b.offer(state("IBU", BOOK, "3"));
        Thread.sleep(300);
        aDone = new CountDownLatch(1);
        a.meet(aDone::countDown);
        b.peers().put("AYAH", new InetSocketAddress("127.0.0.1", a.port()));
        meet(b);
        assertTrue(aDone.await(LanSync.MEET + 5000, TimeUnit.MILLISECONDS));
        assertEquals(List.of(state("IBU", BOOK, "3")), inbox(a)); // only that phone's latest waits
    }

    @Test
    public void aMeetingAfterARestartUsesWhatWasKept() throws Exception {
        a.start(TAG, "AYAH", BOOK);
        a.offer(state("AYAH", BOOK));
        File kept = new File(ctx.getFilesDir(), "lana/offer");
        for (int i = 0; i < 40 && !kept.isFile(); i++) Thread.sleep(50);
        LanSync fresh = new LanSync(ctx, "a"); // the process was gone: the alarm starts a new one
        fresh.assumeWifi = true;
        assertTrue(fresh.shared());
        b.start(TAG, "IBU", BOOK);
        b.offer(state("IBU", BOOK));
        b.resume(); // Ibu's Tally is open
        fresh.peers().put("IBU", new InetSocketAddress("127.0.0.1", b.port()));
        meet(fresh);
        waitFor(gotB, 1);
        assertEquals(List.of(state("AYAH", BOOK)), gotB);
        assertEquals(List.of(state("IBU", BOOK)), inbox(fresh));

        fresh.stop(true); // Leave: nothing kept for the next start
        LanSync after = new LanSync(ctx, "a");
        assertTrue(!after.shared());
        assertEquals("[]", after.take());
    }

    @Test
    public void noMeetingWithoutANotebookOrAStateOfItsOwn() throws Exception {
        meet(a);
        assertEquals(0, a.port());
        a.start(TAG, "AYAH", BOOK);
        CountDownLatch done = new CountDownLatch(1);
        a.meet(done::countDown);
        assertTrue(done.await(100, TimeUnit.MILLISECONDS)); // nothing to hand yet: done at once
        assertEquals(0, a.port());
    }

    @Test
    public void framesTooBigOrCutShortEndIt() throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        LanSync.write(out, "Café 👛");
        assertEquals("Café 👛", LanSync.read(new ByteArrayInputStream(out.toByteArray())));
        ByteArrayOutputStream big = new ByteArrayOutputStream();
        new DataOutputStream(big).writeInt(LanSync.MAX + 1);
        try {
            LanSync.read(new ByteArrayInputStream(big.toByteArray()));
            fail("read a frame over the limit");
        } catch (IOException expected) { }
        byte[] cut = out.toByteArray();
        try {
            LanSync.read(new ByteArrayInputStream(java.util.Arrays.copyOf(cut, cut.length - 2)));
            fail("read a frame cut short");
        } catch (IOException expected) { }
    }
}
