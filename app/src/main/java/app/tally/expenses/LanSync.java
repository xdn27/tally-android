package app.tally.expenses;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * A shared notebook's phones swapping their sealed states over the local network (docs/specs/sync.md §6): this phone
 * listens on a TCP port and announces it with Android's own service discovery (NsdManager, mDNS), finds the notebook's
 * other phones the same way, and swaps with each: the phone that connects sends its state, the other answers with its
 * own. The shell never reads inside a state beyond the notebook's id: the page opens, checks and merges it.
 *
 * While Tally is in front (resume/pause) with a shared notebook (start/stop from the page), and for a few seconds at
 * each quarter hour (meet, from LanAlarm) when it isn't, §6.4: every phone wakes then, so phones whose Tally is closed
 * still swap. A state that comes while Tally isn't in front waits in an inbox (the latest per phone) for the page to
 * take; the notebook, this phone's id and its last sealed state are kept in files for a meeting in a fresh process.
 * The addresses other phones were last reached at are kept too, since many routers pass mDNS badly.
 */
final class LanSync {
    static final String TYPE = "_tally._tcp.";
    static final int PORT = 53340;
    /** A state bigger than this, or a swap slower than TIMEOUT, ends the connection. */
    static final int MAX = 16 << 20, TIMEOUT = 10_000, CONNECT = 4_000;
    /** How long a meeting lasts, and how many times in it this phone tries the phones it knows. */
    static final int MEET = 8_000, MEET_TRIES = 3;
    private static final String PREFS = "tally_lan";
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9]{1,32}"), TAG = Pattern.compile("[A-Za-z0-9_-]{12}");

    /** Where a state that came goes (the page, through MainActivity.deliver). */
    interface Sink { void got(String text); }

    private static LanSync one;

    static synchronized LanSync get(Context ctx, Sink sink) {
        if (one == null) one = new LanSync(ctx.getApplicationContext(), "");
        if (sink != null) one.sink = sink;
        return one;
    }

    private final Context ctx;
    private volatile Sink sink;
    private volatile String tag, dev, book, offer;
    private volatile boolean front, meeting;
    /** Tests: on Wi-Fi whatever the emulated phone says. */
    volatile boolean assumeWifi;
    private final String name;
    private final File dir;
    private ServerSocket server;
    private NsdManager nsd;
    private NsdManager.RegistrationListener reg;
    private NsdManager.DiscoveryListener disc;
    /** NsdManager resolves one service at a time before Android 14: the rest wait here. */
    private final ArrayDeque<NsdServiceInfo> toResolve = new ArrayDeque<>();
    private boolean resolving;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    /** device id → where it was last reached */
    private final Map<String, InetSocketAddress> peers = new ConcurrentHashMap<>();
    /** The addresses swapped with in this meeting: not tried again in it. */
    private final java.util.Set<InetSocketAddress> met = ConcurrentHashMap.newKeySet();

    /** name: "" for the app; tests run two phones in one process, each with its own. */
    LanSync(Context ctx, String name) {
        this.ctx = ctx;
        this.name = name;
        dir = new File(ctx.getFilesDir(), "lan" + name);
        SharedPreferences p = prefs();
        for (Map.Entry<String, ?> e : p.getAll().entrySet()) {
            if (!e.getKey().startsWith("peer.")) continue;
            InetSocketAddress a = parse(String.valueOf(e.getValue()));
            if (a != null) peers.put(e.getKey().substring(5), a);
        }
        String t = p.getString("tag", null), d = p.getString("dev", null), b = p.getString("book", null);
        if (t != null && TAG.matcher(t).matches() && d != null && ID.matcher(d).matches() && b != null
                && ID.matcher(b).matches()) {
            tag = t;
            dev = d;
            book = b;
        }
    }

    private SharedPreferences prefs() { return ctx.getSharedPreferences(PREFS + name, Context.MODE_PRIVATE); }

    /* ---------- what the page says ---------- */

    /** The notebook this phone syncs (tag: §6.1's, from the key; dev: this phone's id); starts if Tally is in front. */
    synchronized void start(String tag, String dev, String book) {
        if (tag == null || !TAG.matcher(tag).matches() || dev == null || !ID.matcher(dev).matches()
                || book == null || !ID.matcher(book).matches()) return;
        boolean same = tag.equals(this.tag) && dev.equals(this.dev) && book.equals(this.book);
        if (!same) {
            down();
            if (this.book != null && !book.equals(this.book)) forgetPeers();
            this.tag = tag;
            this.dev = dev;
            this.book = book;
            offer = null;
            clearFiles();
            prefs().edit().putString("tag", tag).putString("dev", dev).putString("book", book).apply();
        }
        if (name.isEmpty()) LanAlarm.schedule(ctx, true);
        if (front) up();
    }

    /** Leave, or a join given up: stops, and forgets the other phones' addresses when asked. */
    synchronized void stop(boolean forget) {
        down();
        tag = dev = book = offer = null;
        clearFiles();
        prefs().edit().remove("tag").remove("dev").remove("book").apply();
        if (name.isEmpty()) LanAlarm.schedule(ctx, false);
        if (forget) forgetPeers();
    }

    /** A phone removed from the notebook (§7.4): its address isn't tried any more. */
    void forget(String peer) {
        if (peer == null || peers.remove(peer) == null) return;
        prefs().edit().remove("peer." + peer).apply();
    }

    /** True while this phone syncs a notebook (LanAlarm: whether to meet). */
    boolean shared() { return book != null; }

    /** This phone's sealed state, as the page last made it: what it sends and answers with, kept for meetings. */
    void offer(String text) {
        if (text == null || text.length() > MAX || book == null) return;
        offer = text;
        pool.execute(() -> {
            if (text.equals(offer)) put("offer", text);
        });
    }

    /** The states that came while Tally wasn't in front, as a JSON array, taken: the page merges them. */
    synchronized String take() {
        JSONArray a = new JSONArray();
        File[] in = dir.listFiles((d, n) -> n.startsWith("in-"));
        if (in != null) for (File f : in) {
            String t = get(f);
            if (t != null && book != null && accept(t, book) != null) a.put(t);
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
        return a.toString();
    }

    /** Swaps with every phone known (after a change, every minute, Sync now, in a meeting). */
    void syncAll() {
        if (!(front || meeting) || book == null) return;
        for (Map.Entry<String, InetSocketAddress> e : peers.entrySet()) {
            InetSocketAddress a = e.getValue();
            if (!front && met.contains(a)) continue;
            pool.execute(() -> swap(a));
        }
    }

    /** Swaps with one address (the QR's, when joining). */
    void reach(String host, int port) {
        if (!(front || meeting) || book == null || host == null || port <= 0 || port > 65535) return;
        InetSocketAddress a = new InetSocketAddress(host, port);
        pool.execute(() -> swap(a));
    }

    /** {"wifi", "ip", "port", "on"}: for Settings and the QR's address. */
    String status() {
        JSONObject o = new JSONObject();
        try {
            String ip = localIp();
            ServerSocket s = server;
            o.put("wifi", ip != null);
            o.put("ip", ip == null ? "" : ip);
            o.put("port", s == null ? 0 : s.getLocalPort());
            o.put("on", s != null);
        } catch (JSONException ignored) { }
        return o.toString();
    }

    /* ---------- in front or not (MainActivity) ---------- */

    synchronized void resume() {
        front = true;
        if (book != null) up();
    }

    synchronized void pause() {
        front = false;
        if (!meeting) down();
    }

    /* ---------- a quarter hour's meeting (LanAlarm) ---------- */

    /**
     * Listens, announces and tries the phones it knows a few times for MEET ms, then stops (unless Tally came to the
     * front meanwhile); done runs after. Nothing on a phone off Wi-Fi, or with no state of its own yet.
     */
    void meet(Runnable done) {
        synchronized (this) {
            if (book == null || mine() == null || !(assumeWifi || localIp() != null) || meeting) {
                done.run();
                return;
            }
            meeting = true;
            met.clear();
            up();
        }
        new Thread(() -> {
            try {
                for (int i = 1; i < MEET_TRIES; i++) {
                    Thread.sleep(MEET / MEET_TRIES);
                    syncAll();
                }
                Thread.sleep(MEET / MEET_TRIES);
            } catch (InterruptedException ignored) {
            } finally {
                synchronized (LanSync.this) {
                    meeting = false;
                    if (!front) down();
                }
                done.run();
            }
        }, "tally-lan-meet").start();
    }

    /* ---------- listening and announcing ---------- */

    private synchronized void up() {
        if (server != null || book == null) return;
        try {
            ServerSocket s = new ServerSocket();
            s.setReuseAddress(true);
            try {
                s.bind(new InetSocketAddress(PORT));
            } catch (IOException taken) {
                s.close();
                s = new ServerSocket(0);
            }
            server = s;
        } catch (IOException e) {
            return;
        }
        final ServerSocket s = server;
        Thread t = new Thread(() -> {
            while (!s.isClosed()) {
                try {
                    Socket c = s.accept();
                    pool.execute(() -> answer(c));
                } catch (IOException | RuntimeException e) {
                    if (s.isClosed()) break;
                }
            }
        }, "tally-lan");
        t.setDaemon(true);
        t.start();
        announce(s.getLocalPort());
        syncAll();
    }

    private synchronized void down() {
        if (server != null) {
            try { server.close(); } catch (IOException ignored) { }
            server = null;
        }
        NsdManager n = nsd;
        if (n != null) {
            if (reg != null) try { n.unregisterService(reg); } catch (RuntimeException ignored) { }
            if (disc != null) try { n.stopServiceDiscovery(disc); } catch (RuntimeException ignored) { }
        }
        reg = null;
        disc = null;
        synchronized (toResolve) {
            toResolve.clear();
            resolving = false;
        }
    }

    private void announce(int port) {
        try {
            nsd = (NsdManager) ctx.getSystemService(Context.NSD_SERVICE);
        } catch (RuntimeException e) {
            nsd = null;
        }
        if (nsd == null) return;
        NsdServiceInfo me = new NsdServiceInfo();
        me.setServiceName(prefix() + dev);
        me.setServiceType(TYPE);
        me.setPort(port);
        reg = new NsdManager.RegistrationListener() {
            @Override public void onRegistrationFailed(NsdServiceInfo i, int code) { }
            @Override public void onUnregistrationFailed(NsdServiceInfo i, int code) { }
            @Override public void onServiceRegistered(NsdServiceInfo i) { }
            @Override public void onServiceUnregistered(NsdServiceInfo i) { }
        };
        disc = new NsdManager.DiscoveryListener() {
            @Override public void onStartDiscoveryFailed(String type, int code) { }
            @Override public void onStopDiscoveryFailed(String type, int code) { }
            @Override public void onDiscoveryStarted(String type) { }
            @Override public void onDiscoveryStopped(String type) { }
            @Override public void onServiceLost(NsdServiceInfo i) { }

            @Override
            public void onServiceFound(NsdServiceInfo i) {
                String n = i.getServiceName();
                if (n == null || !n.startsWith(prefix()) || n.equals(prefix() + dev)) return;
                synchronized (toResolve) { toResolve.add(i); }
                resolveNext();
            }
        };
        try {
            nsd.registerService(me, NsdManager.PROTOCOL_DNS_SD, reg);
            nsd.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, disc);
        } catch (RuntimeException ignored) { }
    }

    private String prefix() { return "tally-" + tag + "-"; }

    @SuppressWarnings("deprecation") // resolveService: its replacement needs Android 14
    private void resolveNext() {
        NsdServiceInfo next;
        synchronized (toResolve) {
            if (resolving || toResolve.isEmpty() || nsd == null) return;
            next = toResolve.poll();
            resolving = true;
        }
        try {
            nsd.resolveService(next, new NsdManager.ResolveListener() {
                @Override
                public void onResolveFailed(NsdServiceInfo i, int code) { done(); }

                @Override
                public void onServiceResolved(NsdServiceInfo i) {
                    InetAddress h = i.getHost();
                    String n = i.getServiceName();
                    if (h != null && n != null && n.startsWith(prefix())) {
                        InetSocketAddress a = new InetSocketAddress(h, i.getPort());
                        remember(n.substring(prefix().length()), a);
                        pool.execute(() -> swap(a));
                    }
                    done();
                }

                private void done() {
                    synchronized (toResolve) { resolving = false; }
                    resolveNext();
                }
            });
        } catch (RuntimeException e) {
            synchronized (toResolve) { resolving = false; }
        }
    }

    /* ---------- swapping ---------- */

    /** This phone connects: sends its state (or a hello while joining), takes the answer. */
    void swap(InetSocketAddress a) {
        String b = book;
        if (b == null) return;
        String mine = mine();
        try (Socket s = new Socket()) {
            s.connect(a, CONNECT);
            s.setSoTimeout(TIMEOUT);
            write(s.getOutputStream(), mine != null ? mine : hello(b));
            String back = read(s.getInputStream());
            String from = accept(back, b);
            if (from != null) {
                remember(from, a);
                if (meeting) met.add(a);
                got(back, from);
            }
        } catch (IOException | RuntimeException ignored) {
            // not there (any more): left for discovery to find again
        }
    }

    /** Another phone connected: takes its state, answers with this phone's. */
    void answer(Socket c) {
        try (Socket s = c) {
            s.setSoTimeout(TIMEOUT);
            String b = book;
            String in = read(s.getInputStream());
            if (b == null || !sameBook(in, b)) return;
            String from = accept(in, b);
            if (from != null) got(in, from);
            String mine = mine();
            if (mine != null) write(s.getOutputStream(), mine);
        } catch (IOException | RuntimeException ignored) { }
    }

    /** A state that came: to the page while Tally is in front, else to the inbox, in place of that phone's last. */
    private void got(String text, String from) {
        Sink k = sink;
        if (front && k != null) k.got(text);
        else put("in-" + from, text);
    }

    /** This phone's state: as handed, else as kept (a meeting in a fresh process). */
    private String mine() {
        String m = offer;
        if (m == null && book != null) {
            m = get(new File(dir, "offer"));
            if (m != null && dev != null && dev.equals(accept(m, book))) offer = m;
            else m = null;
        }
        return m;
    }

    /* ---------- files ---------- */

    private synchronized void put(String file, String text) {
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File f = new File(dir, file), tmp = new File(dir, file + ".tmp");
        try (FileOutputStream o = new FileOutputStream(tmp)) {
            o.write(text.getBytes(StandardCharsets.UTF_8));
            o.getFD().sync();
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            return;
        }
        //noinspection ResultOfMethodCallIgnored
        tmp.renameTo(f);
    }

    private static String get(File f) {
        if (!f.isFile() || f.length() > MAX) return null;
        try (FileInputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] chunk = new byte[1 << 16];
            for (int r; (r = in.read(chunk)) > 0; ) buf.write(chunk, 0, r);
            return new String(buf.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return null;
        }
    }

    private synchronized void clearFiles() {
        File[] all = dir.listFiles();
        //noinspection ResultOfMethodCallIgnored
        if (all != null) for (File f : all) f.delete();
    }

    static String hello(String book) {
        try {
            return new JSONObject().put("tally", "hello").put("book", book).toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    /** The sending phone's id, when text is a phone's state of this notebook (not a hello); else null. */
    static String accept(String text, String book) {
        try {
            JSONObject o = new JSONObject(text);
            String d = o.optString("dev", "");
            return "member".equals(o.optString("tally")) && book.equals(o.optString("book")) && ID.matcher(d).matches()
                    ? d : null;
        } catch (JSONException | RuntimeException e) {
            return null;
        }
    }

    static boolean sameBook(String text, String book) {
        try {
            return book.equals(new JSONObject(text).optString("book"));
        } catch (JSONException | RuntimeException e) {
            return false;
        }
    }

    /** A frame: its length in 4 bytes, then UTF-8. */
    static void write(OutputStream out, String text) throws IOException {
        byte[] b = text.getBytes(StandardCharsets.UTF_8);
        if (b.length > MAX) throw new IOException("too big");
        DataOutputStream d = new DataOutputStream(out);
        d.writeInt(b.length);
        d.write(b);
        d.flush();
    }

    static String read(InputStream in) throws IOException {
        DataInputStream d = new DataInputStream(in);
        int n = d.readInt();
        if (n < 0 || n > MAX) throw new IOException("bad size");
        ByteArrayOutputStream buf = new ByteArrayOutputStream(Math.min(n, 1 << 16));
        byte[] chunk = new byte[1 << 16];
        int left = n;
        while (left > 0) {
            int r = d.read(chunk, 0, Math.min(chunk.length, left));
            if (r < 0) throw new IOException("cut short");
            buf.write(chunk, 0, r);
            left -= r;
        }
        return new String(buf.toByteArray(), StandardCharsets.UTF_8);
    }

    /* ---------- addresses ---------- */

    private void remember(String peer, InetSocketAddress a) {
        if (peer == null || peer.equals(dev) || !ID.matcher(peer).matches() || a.getAddress() == null) return;
        if (a.equals(peers.get(peer))) return;
        peers.put(peer, a);
        prefs().edit().putString("peer." + peer, a.getAddress().getHostAddress() + "|" + a.getPort()).apply();
    }

    private void forgetPeers() {
        peers.clear();
        SharedPreferences.Editor e = prefs().edit();
        for (Iterator<String> it = prefs().getAll().keySet().iterator(); it.hasNext(); ) {
            String k = it.next();
            if (k.startsWith("peer.")) e.remove(k);
        }
        e.apply();
    }

    static InetSocketAddress parse(String s) {
        int bar = s.lastIndexOf('|');
        if (bar <= 0) return null;
        try {
            int port = Integer.parseInt(s.substring(bar + 1));
            return port > 0 && port <= 65535 ? new InetSocketAddress(s.substring(0, bar), port) : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** This phone's IPv4 address on Wi-Fi (or Ethernet), or null when it isn't on one. */
    private String localIp() {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return null;
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities c = cm.getNetworkCapabilities(n);
                if (c == null || !(c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        || c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) continue;
                LinkProperties lp = cm.getLinkProperties(n);
                if (lp == null) continue;
                for (LinkAddress la : lp.getLinkAddresses())
                    if (la.getAddress() instanceof Inet4Address && !la.getAddress().isLoopbackAddress())
                        return la.getAddress().getHostAddress();
            }
        } catch (RuntimeException ignored) { }
        return null;
    }

    /* ---------- for tests ---------- */

    void sinkTo(Sink k) { sink = k; }

    synchronized int port() { return server == null ? 0 : server.getLocalPort(); }

    Map<String, InetSocketAddress> peers() { return peers; }
}
