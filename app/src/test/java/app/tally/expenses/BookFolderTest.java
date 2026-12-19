package app.tally.expenses;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;

import java.util.Arrays;

/**
 * A shared notebook's folder (BookFolder, docs/specs/sync.md §6): Tally writes only its own phone's file and the
 * notebook's, lists and reads only those, and never touches anything else the folder holds.
 */
@RunWith(RobolectricTestRunner.class)
public class BookFolderTest {
    private Context ctx;
    private FakeFolder folder;

    @Before
    public void setUp() {
        ctx = RuntimeEnvironment.getApplication();
        folder = Robolectric.buildContentProvider(FakeFolder.class).create(FakeFolder.AUTHORITY).get();
        BookFolder.forget(ctx);
        BookFolder.setFolder(ctx, FakeFolder.TREE);
    }

    @Test
    public void namesTallyMayTouch() {
        assertTrue(BookFolder.nameOk("tally-book.json"));
        assertTrue(BookFolder.nameOk("tally-A1b2.json"));
        assertFalse(BookFolder.nameOk("tally-A1b2-new.json")); // the copy written first is never another phone's
        assertFalse(BookFolder.nameOk("tally-A1b2.sync-conflict-20261219-1.json"));
        assertFalse(BookFolder.nameOk("tally-A1b2 (1).json"));
        assertFalse(BookFolder.nameOk("Tally backup.json"));
        assertFalse(BookFolder.nameOk("../tally-A.json"));
        assertFalse(BookFolder.nameOk(null));
    }

    @Test
    public void writesItsFileAndLeavesNoCopy() throws Exception {
        assertNull(BookFolder.write(ctx, "tally-A.json", "{\"a\":1}"));
        assertEquals("{\"a\":1}", folder.text("tally-A.json"));
        assertEquals(Arrays.asList("tally-A.json"), folder.names());
        assertTrue(folder.written.indexOf("tally-A-new.json") < folder.written.indexOf("tally-A.json"));
        // a shorter text later: the file holds exactly it, no tail of the old one
        assertNull(BookFolder.write(ctx, "tally-A.json", "{}"));
        assertEquals("{}", folder.text("tally-A.json"));
    }

    @Test
    public void refusesOtherNames() throws Exception {
        assertEquals(BookFolder.E_WRITE, BookFolder.write(ctx, "Tally backup.json", "{}"));
        assertEquals(BookFolder.E_WRITE, BookFolder.write(ctx, "notes.txt", "{}"));
        assertTrue(folder.names().isEmpty());
    }

    @Test
    public void aFailedWriteSaysSo() throws Exception {
        folder.put("tally-A.json", "{\"old\":1}");
        folder.locked = "tally-A.json";
        assertEquals(BookFolder.E_WRITE, BookFolder.write(ctx, "tally-A.json", "{\"new\":1}"));
        assertEquals("{\"old\":1}", folder.text("tally-A.json"));
        folder.locked = null;
        folder.broken = new SecurityException("no longer allowed");
        assertEquals(BookFolder.E_NO_ACCESS, BookFolder.write(ctx, "tally-A.json", "{}"));
    }

    @Test
    public void listsOnlyNotebookFiles() throws Exception {
        folder.put("tally-book.json", "{}");
        folder.put("tally-A.json", "{}");
        folder.put("tally-B.json", "{\"b\":2}");
        folder.put("tally-B.sync-conflict-20261219.json", "{}");
        folder.put("tally-C-new.json", "{}");
        folder.put("Tally backup.json", "{}");
        folder.put("photo.jpg", "x");
        JSONArray files = new JSONObject(BookFolder.list(ctx)).getJSONArray("files");
        String[] names = new String[files.length()];
        for (int i = 0; i < names.length; i++) names[i] = files.getJSONObject(i).getString("name");
        Arrays.sort(names);
        assertEquals(Arrays.asList("tally-A.json", "tally-B.json", "tally-book.json"), Arrays.asList(names));
        for (int i = 0; i < files.length(); i++) {
            JSONObject f = files.getJSONObject(i);
            assertTrue(f.getLong("modified") > 0);
            if ("tally-B.json".equals(f.getString("name"))) assertEquals(7, f.getLong("size"));
        }
    }

    @Test
    public void readsFilesByName() throws Exception {
        folder.put("tally-B.json", "{\"b\":2}");
        folder.put("photo.jpg", "x");
        JSONObject r = new JSONObject(BookFolder.read(ctx, new JSONArray(Arrays.asList("tally-B.json", "tally-C.json", "photo.jpg"))));
        assertEquals("{\"b\":2}", r.getJSONObject("tally-B.json").getString("text"));
        assertEquals(BookFolder.E_READ, r.getJSONObject("tally-C.json").getString("error"));
        assertEquals(BookFolder.E_READ, r.getJSONObject("photo.jpg").getString("error"));
    }

    @Test
    public void withoutAFolder() throws Exception {
        BookFolder.forget(ctx);
        assertEquals(BookFolder.E_NO_FOLDER, BookFolder.write(ctx, "tally-A.json", "{}"));
        assertEquals(BookFolder.E_NO_FOLDER, new JSONObject(BookFolder.list(ctx)).getString("error"));
        assertFalse(new JSONObject(BookFolder.status(ctx)).getBoolean("folder"));
    }

    @Test
    public void aGoneFolderSaysSo() throws Exception {
        folder.broken = new IllegalArgumentException("gone");
        assertEquals(BookFolder.E_GONE, new JSONObject(BookFolder.list(ctx)).getString("error"));
    }
}
