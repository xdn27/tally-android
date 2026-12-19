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
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Two phones' LanSync on this machine's loopback, with real sockets (docs/specs/sync.md §6.2): a swap carries each
 * phone's state to the other; a joining phone's hello gets the notebook without handing anything on; another
 * notebook's phone gets nothing; and frames too big or cut short end the connection.
 */
@RunWith(RobolectricTestRunner.class)
public class LanSyncTest {
    private static final String TAG = "abcdefABCDEF", BOOK = "BOOK1";
    private Context ctx;
    private LanSync a, b;
    private final List<String> gotA = new CopyOnWriteArrayList<>(), gotB = new CopyOnWriteArrayList<>();

    private static String state(String dev, String book) {
        return "{\"tally\":\"member\",\"format\":1,\"book\":\"" + book + "\",\"dev\":\"" + dev + "\",\"iv\":\"x\",\"data\":\"y\"}";
    }

    @Before
    public void setUp() {
        ctx = RuntimeEnvironment.getApplication();
        a = new LanSync(ctx);
        b = new LanSync(ctx);
        a.sinkTo(gotA::add);
        b.sinkTo(gotB::add);
    }

    @After
    public void tearDown() {
        a.pause();
        b.pause();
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
