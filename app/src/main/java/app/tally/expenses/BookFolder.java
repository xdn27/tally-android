package app.tally.expenses;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

/**
 * A shared notebook's folder (docs/specs/sync.md §6): picked once with Android's folder picker, and kept in step on
 * every phone by another app (Syncthing, a cloud app). Each phone writes only its own file, "tally-&lt;device&gt;.json",
 * and the notebook's "tally-book.json"; it reads the other phones' files. The page encrypts, decrypts and merges: this
 * class only moves bytes, and touches no file but those two kinds, whatever else the folder holds (a sync app's
 * conflict copies included: their names never match).
 */
final class BookFolder {
    private BookFolder() { }

    static final String BOOK = "tally-book.json";
    /** A phone's file, and the copy written first (never read by the others: its name isn't a phone's). */
    private static final Pattern MEMBER = Pattern.compile("tally-[A-Za-z0-9]{1,32}\\.json");
    private static final String PREFS = "tally_book";
    /** One write or read of the folder at a time. */
    private static final Object RUN = new Object();

    static final String E_NO_FOLDER = "no_folder", E_NO_ACCESS = "no_access", E_GONE = "folder_gone",
            E_WRITE = "write_failed", E_READ = "read_failed";

    /** Whether Tally may write {@code name}: the notebook's file or a phone's. */
    static boolean nameOk(String name) {
        return name != null && (BOOK.equals(name) || MEMBER.matcher(name).matches());
    }

    /** A folder picked for the shared notebook (its permission already taken): remembered, the old one let go. */
    static void setFolder(Context ctx, Uri tree) {
        SharedPreferences p = prefs(ctx);
        String old = p.getString("tree", null);
        if (old != null && !old.equals(tree.toString())) release(ctx, old);
        p.edit().putString("tree", tree.toString()).apply();
    }

    /** Leaving the shared notebook: the folder is forgotten (and its permission given back, unless backups use it). */
    static void forget(Context ctx) {
        SharedPreferences p = prefs(ctx);
        String old = p.getString("tree", null);
        p.edit().remove("tree").apply();
        if (old != null) release(ctx, old);
    }

    /** Gives a folder's permission back, unless the daily backup uses the same one. */
    private static void release(Context ctx, String tree) {
        if (tree.equals(BackupReceiver.folder(ctx))) return;
        try {
            ctx.getContentResolver().releasePersistableUriPermission(Uri.parse(tree),
                    Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException ignored) { }
    }

    /** The folder's tree, or null when none is picked. Also read by BackupReceiver, which shares the same rule. */
    static String folder(Context ctx) { return prefs(ctx).getString("tree", null); }

    /** {folder: whether one is picked, usable: Tally still holds its permission}. */
    static String status(Context ctx) {
        String t = folder(ctx);
        boolean usable = false;
        if (t != null)
            for (UriPermission u : ctx.getContentResolver().getPersistedUriPermissions())
                if (u.getUri().toString().equals(t) && u.isReadPermission() && u.isWritePermission()) usable = true;
        try {
            return new JSONObject().put("folder", t != null).put("usable", usable).toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    /**
     * Writes {@code text} as {@code name} in the folder: first as a copy ("tally-…-new.json"), read back, then into the
     * file itself, read back, and the copy deleted, as the daily backup writes (BackupReceiver.write). Null when it
     * landed, else the problem's code.
     */
    static String write(Context ctx, String name, String text) {
        if (!nameOk(name)) return E_WRITE; // never a file Tally doesn't own
        String t = folder(ctx);
        if (t == null) return E_NO_FOLDER;
        Uri tree = Uri.parse(t);
        ContentResolver cr = ctx.getContentResolver();
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        String temp = name.replace(".json", "-new.json");
        synchronized (RUN) {
            try {
                Uri dir = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
                Uri tmp = find(cr, tree, temp);
                if (tmp == null) tmp = DocumentsContract.createDocument(cr, dir, "application/json", temp);
                if (tmp == null || !BackupReceiver.put(cr, tmp, bytes)) return E_WRITE;
                Uri main = find(cr, tree, name);
                if (main == null) main = DocumentsContract.createDocument(cr, dir, "application/json", name);
                if (main == null || !BackupReceiver.put(cr, main, bytes)) return E_WRITE;
                try { DocumentsContract.deleteDocument(cr, tmp); } catch (Exception ignored) { }
                return null;
            } catch (SecurityException e) {
                return E_NO_ACCESS;
            } catch (Exception e) {
                return E_GONE;
            }
        }
    }

    /**
     * The notebook's and phones' files in the folder: {files: [{name, modified (ms, 0 when the folder's app doesn't
     * say), size}]} or {error}. Nothing else in the folder is listed.
     */
    static String list(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            String t = folder(ctx);
            if (t == null) return o.put("error", E_NO_FOLDER).toString();
            Uri tree = Uri.parse(t);
            Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
            String[] cols = {DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_LAST_MODIFIED,
                    DocumentsContract.Document.COLUMN_SIZE};
            JSONArray files = new JSONArray();
            synchronized (RUN) {
                try (Cursor c = ctx.getContentResolver().query(kids, cols, null, null, null)) {
                    while (c != null && c.moveToNext()) {
                        String name = c.getString(0);
                        if (!nameOk(name)) continue;
                        files.put(new JSONObject().put("name", name).put("modified", c.isNull(1) ? 0 : c.getLong(1))
                                .put("size", c.isNull(2) ? 0 : c.getLong(2)));
                    }
                }
            }
            return o.put("files", files).toString();
        } catch (SecurityException e) {
            return json(o, E_NO_ACCESS);
        } catch (Exception e) {
            return json(o, E_GONE);
        }
    }

    /** Files' texts by name ({name: {text} or {error}}), each at most BackupReceiver.MAX; names Tally doesn't own are refused. */
    static String read(Context ctx, JSONArray names) {
        JSONObject o = new JSONObject();
        String t = folder(ctx);
        ContentResolver cr = ctx.getContentResolver();
        for (int i = 0; i < names.length(); i++) {
            String name = names.optString(i);
            JSONObject r = new JSONObject();
            try {
                try {
                    if (!nameOk(name)) r.put("error", E_READ); // never a file Tally doesn't own
                    else if (t == null) r.put("error", E_NO_FOLDER);
                    else synchronized (RUN) {
                        Uri doc = find(cr, Uri.parse(t), name);
                        if (doc == null) r.put("error", E_READ);
                        else r.put("text", new String(BackupReceiver.readDoc(cr, doc, BackupReceiver.MAX), StandardCharsets.UTF_8));
                    }
                } catch (SecurityException e) {
                    r.put("error", E_NO_ACCESS);
                } catch (Exception e) {
                    r.put("error", E_READ);
                }
                o.put(name, r);
            } catch (JSONException ignored) { }
        }
        return o.toString();
    }

    /** A file directly in the folder, by its exact name. */
    private static Uri find(ContentResolver cr, Uri tree, String name) {
        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        String[] cols = {DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME};
        try (Cursor c = cr.query(kids, cols, null, null, null)) {
            while (c != null && c.moveToNext())
                if (name.equals(c.getString(1))) return DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0));
        }
        return null;
    }

    private static String json(JSONObject o, String err) {
        try {
            return o.put("error", err).toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    private static SharedPreferences prefs(Context ctx) { return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
}
