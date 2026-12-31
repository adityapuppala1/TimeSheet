package app.timesphere.mobile;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.MimeTypeMap;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.core.content.FileProvider;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import app.timesphere.mobile.rules.FileNames;
import app.timesphere.mobile.rules.FileShelf;
import app.timesphere.mobile.rules.NavigationRules;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Downloads. A file comes from the page itself (native/files.js) or from an address of the workspace, waits in the app's own cache, and the person then
 * decides: open it in another app, save it where they choose, or neither. Nothing is written to the phone's storage without that, so no storage permission
 * is needed and a page can't leave files behind. One file at a time: while the person decides about one, no other is taken. After "Cancel" and "Save" it is
 * deleted at once; one that another app was given stays for an hour (FileShelf).
 *
 * TimeSphereFiles is the only thing of the app that a page can reach. The web view itself gives it to the chosen origin alone, and it takes files only.
 */
final class FileSaver {

    private static final String NAME = "TimeSphereFiles";
    private static final int LARGEST_PART = 1024 * 1024;
    /** Longer than any honest message: a part and a few words around it. */
    private static final int LARGEST_MESSAGE = LARGEST_PART + 16 * 1024;
    /** files.js waits for an answer after each message, so more than a few in line come from something else. */
    private static final int MESSAGES_IN_LINE = 8;
    private static final int TIMEOUT_MS = 30_000;
    /** A MIME type. A longer one is nonsense, and it goes to other apps with the file. */
    private static final int LONGEST_TYPE = 100;
    private static final String WAITING = "file_to_save";
    private static final String WAITING_TYPE = "type_to_save";
    private static final long SAME_WORDS_AFTER_MS = 4_000;

    private final WorkspaceActivity activity;
    private final String workspace;
    private final ActivityResultLauncher<Intent> choosePlace;
    /** Everything about files happens on this one thread, in order. */
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final FileShelf shelf;
    private final AtomicInteger messages = new AtomicInteger();
    /** From the moment a server is asked for a file, or a page has given one, until the person has decided about it. */
    private final AtomicBoolean busy = new AtomicBoolean();
    private JavaScriptReplyProxy page;
    private Incoming incoming;
    /** Chosen to be saved, while the phone asks where. */
    private File waiting;
    private String waitingType;
    /** What the question on the screen, or the phone's own "where?", is about. */
    private volatile File undecided;
    private int lastWords;
    private long lastWordsAt;

    private static final class Incoming {

        File file;
        OutputStream out;
        String type;
        long size;
        long got;
        boolean view;
    }

    FileSaver(WorkspaceActivity activity, String workspace, Bundle state) {
        this.activity = activity;
        this.workspace = workspace;
        shelf = shelf(activity);
        String path = state == null ? null : state.getString(WAITING);
        if (path != null) {
            waiting = undecided = new File(path);
            waitingType = state.getString(WAITING_TYPE);
            busy.set(true);
        }
        choosePlace = activity.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            Uri place = result.getData() == null ? null : result.getData().getData();
            File file = waiting;
            waiting = null;
            if (file == null) return;
            // Not saved after all: the person sees the question again and can still open it or cancel.
            if (place == null) offer(file, waitingType, false);
            else work.execute(() -> copy(file, place));
        });
    }

    void keep(Bundle state) {
        if (waiting == null) return;
        state.putString(WAITING, waiting.getPath());
        state.putString(WAITING_TYPE, waitingType);
    }

    /** @param forGood false: Android makes the screen anew in a moment, and the phone may still be asking where to save. */
    void close(boolean forGood) {
        if (forGood || waiting == null) done();
        work.execute(this::drop);
        work.shutdown();
    }

    static FileShelf shelf(Context context) {
        return new FileShelf(context.getCacheDir(), System::currentTimeMillis);
    }

    private static boolean tidied;

    /**
     * What an earlier process left goes, once in the life of each process and whichever screen comes first.
     *
     * @param state of a workspace's screen that Android makes anew. The file the person is saving and the photo being taken stay.
     */
    static void tidyOnce(Context context, Bundle state) {
        if (tidied) return;
        tidied = true;
        Set<File> keep = new HashSet<>();
        for (String name : new String[] { WAITING, WorkspaceChromeClient.TAKING }) {
            String path = state == null ? null : state.getString(name);
            if (path != null) keep.add(new File(path));
        }
        shelf(context).tidy(keep);
    }

    /** The person decided, or can't any more. */
    private void done() {
        File file = undecided;
        undecided = null;
        shelf.forget(file);
        busy.set(false);
    }

    private long room() {
        return FileShelf.room(activity.getCacheDir().getUsableSpace());
    }

    /* ---------- From the page ---------- */

    void listen(WebView web) {
        // An old web view without these gets no downloads of files a page makes. Never addJavascriptInterface instead: every frame of every site would have it.
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        Set<String> onlyHere = Collections.singleton(workspace);
        WebViewCompat.addWebMessageListener(web, NAME, onlyHere, (view, message, origin, mainFrame, reply) -> {
            if (!mainFrame || !workspace.equals(NavigationRules.originOf(origin.toString()))) return;
            // Asking anything else for its text would end the app.
            if (message.getType() != WebMessageCompat.TYPE_STRING) return;
            String text = message.getData();
            if (text == null || work.isShutdown()) return;
            if (text.length() > LARGEST_MESSAGE || messages.get() >= MESSAGES_IN_LINE) {
                reply.postMessage("no");
                return;
            }
            messages.incrementAndGet();
            work.execute(() -> {
                messages.decrementAndGet();
                take(text, reply);
            });
        });
        WebViewCompat.addDocumentStartJavaScript(web, script(), onlyHere);
    }

    private String script() {
        try (InputStream in = activity.getAssets().open("files.js")) {
            byte[] all = new byte[in.available()];
            int length = 0;
            for (int n; length < all.length && (n = in.read(all, length, all.length - length)) > 0; ) length += n;
            return new String(all, 0, length, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new IllegalStateException("files.js is part of the app", e);
        }
    }

    private void take(String text, JavaScriptReplyProxy reply) {
        boolean ok;
        try {
            JSONObject message = new JSONObject(text);
            switch (message.optString("kind")) {
                case "hello":
                    // A new page. What the one before was sending is not finished any more.
                    drop();
                    page = reply;
                    return;
                case "begin":
                    ok = begin(message);
                    break;
                case "part":
                    ok = add(message.getString("data"));
                    break;
                case "end":
                    ok = finish();
                    break;
                default:
                    drop();
                    ok = true;
            }
        } catch (JSONException | IOException | RuntimeException | StackOverflowError e) {
            // The page decides what is in here. Brackets in brackets, thousands of them, are more than the reader of JSON can take.
            drop();
            say(R.string.download_failed);
            ok = false;
        }
        answer(reply, ok ? "ok" : "no");
    }

    private void answer(JavaScriptReplyProxy reply, String text) {
        activity.runOnUiThread(() -> {
            if (!activity.isDestroyed()) reply.postMessage(text);
        });
    }

    private boolean begin(JSONObject message) throws IOException {
        drop();
        long size = message.optLong("size", -1);
        if (size < 0) return false;
        if (busy.get()) {
            say(R.string.one_file_at_a_time);
            return false;
        }
        if (!shelf.mayTakeAnother()) {
            say(R.string.too_many_files);
            return false;
        }
        if (size > room()) {
            say(R.string.download_too_large);
            return false;
        }
        Incoming next = new Incoming();
        next.file = shelf.empty(FileNames.safe(message.optString("name")));
        next.type = message.optString("type");
        next.size = size;
        next.view = message.optBoolean("view");
        next.out = new FileOutputStream(next.file);
        incoming = next;
        return true;
    }

    private boolean add(String data) throws IOException {
        if (incoming == null || data.length() > LARGEST_PART) {
            drop();
            return false;
        }
        byte[] part = Base64.decode(data, Base64.DEFAULT);
        incoming.got += part.length;
        if (incoming.got > incoming.size) {
            drop();
            return false;
        }
        incoming.out.write(part);
        return true;
    }

    private boolean finish() throws IOException {
        Incoming done = incoming;
        if (done == null) return false;
        if (done.got != done.size || !busy.compareAndSet(false, true)) {
            drop();
            return false;
        }
        undecided = done.file;
        incoming = null;
        try {
            done.out.close();
        } catch (IOException e) {
            done();
            throw e;
        }
        offer(done.file, done.type, done.view);
        return true;
    }

    private void drop() {
        if (incoming == null) return;
        try {
            incoming.out.close();
        } catch (IOException ignored) {
            // It is deleted anyway.
        }
        shelf.forget(incoming.file);
        incoming = null;
    }

    /* ---------- From an address ---------- */

    /** The web view got something it does not show. */
    void onDownload(String url, String type) {
        if (url.startsWith("blob:" + workspace + "/")) {
            // A PDF in a frame. The page has the bytes; it is asked for them.
            if (!work.isShutdown()) work.execute(() -> {
                if (page != null) answer(page, "view " + url);
            });
            return;
        }
        if (NavigationRules.isInside(workspace, url)) fetch(url, type);
        else if (NavigationRules.forPage(workspace, url) == NavigationRules.Where.BROWSER) activity.leave(url, false);
        else say(R.string.download_failed);
    }

    /** With the sign-in cookies of that address, as the web view itself would ask, and none is stored. Only ever for the workspace's own origin. */
    void fetch(String url, String type) {
        if (!NavigationRules.isInside(workspace, url) || work.isShutdown()) return;
        if (!busy.compareAndSet(false, true)) {
            say(R.string.one_file_at_a_time);
            return;
        }
        if (!shelf.mayTakeAnother()) {
            busy.set(false);
            say(R.string.too_many_files);
            return;
        }
        String cookies = CookieManager.getInstance().getCookie(url);
        String agent = activity.userAgent();
        say(R.string.downloading);
        work.execute(() -> {
            HttpURLConnection connection = null;
            try {
                connection = Connections.open(url, TIMEOUT_MS, cookies);
                connection.setRequestProperty("User-Agent", agent);
                if (connection.getResponseCode() != 200) throw new IOException("HTTP " + connection.getResponseCode());
                long room = room();
                if (connection.getContentLengthLong() > room) throw new TooLarge();
                File file = shelf.empty(FileNames.fromHeader(connection.getHeaderField("Content-Disposition"), url));
                undecided = file;
                try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(file)) {
                    // Not every server says how much is coming, and one may say the wrong number.
                    pour(in, out, room);
                }
                String said = connection.getContentType();
                offer(file, said == null ? type : said.split(";", 2)[0].trim(), false);
            } catch (IOException | RuntimeException e) {
                // RuntimeException: an address or a cookie of the page that Java does not take.
                done();
                say(e instanceof TooLarge ? R.string.download_too_large : R.string.download_failed);
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    private static final class TooLarge extends IOException {}

    private static void pour(InputStream in, OutputStream out, long most) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        long total = 0;
        for (int n; (n = in.read(buffer)) > 0; ) {
            total += n;
            if (total > most) throw new TooLarge();
            out.write(buffer, 0, n);
        }
    }

    /* ---------- What to do with it ---------- */

    private static String typeOf(File file, String said) {
        String name = file.getName();
        String known = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT));
        if (known != null) return known;
        return said != null && said.length() <= LONGEST_TYPE && said.matches("[\\w.+-]+/[\\w.+-]+") ? said : "application/octet-stream";
    }

    private void offer(File file, String said, boolean onlyToSee) {
        String type = typeOf(file, said);
        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) {
                done();
                return;
            }
            undecided = file;
            new AlertDialog.Builder(activity)
                .setTitle(file.getName())
                .setMessage(onlyToSee ? R.string.file_not_shown_here : R.string.file_ready)
                .setPositiveButton(R.string.open, (dialog, which) -> open(file, type))
                .setNeutralButton(R.string.save, (dialog, which) -> save(file, type))
                .setNegativeButton(R.string.cancel, (dialog, which) -> done())
                .setOnCancelListener(dialog -> done())
                .show();
        });
    }

    private void open(File file, String type) {
        File lent = file;
        try {
            lent = undecided = shelf.lend(file);
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", lent);
            activity.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(uri, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
            // It stays for the other app. Later it goes by itself.
            undecided = null;
            busy.set(false);
        } catch (ActivityNotFoundException | SecurityException e) {
            say(R.string.no_app_for_file);
            offer(lent, type, false);
        } catch (IOException e) {
            done();
            say(R.string.download_failed);
        }
    }

    private void save(File file, String type) {
        waiting = file;
        waitingType = type;
        try {
            choosePlace.launch(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, file.getName()));
        } catch (ActivityNotFoundException e) {
            waiting = null;
            done();
            say(R.string.download_failed);
        }
    }

    private void copy(File file, Uri place) {
        try (InputStream in = new FileInputStream(file); OutputStream out = activity.getContentResolver().openOutputStream(place, "wt")) {
            if (out == null) throw new IOException("no place");
            pour(in, out, Long.MAX_VALUE);
            say(R.string.file_saved);
        } catch (IOException | SecurityException e) {
            say(R.string.download_failed);
        } finally {
            done();
        }
    }

    private void say(int text) {
        activity.runOnUiThread(() -> {
            // A page that tries without end must not cover the screen with the same words.
            long now = SystemClock.elapsedRealtime();
            if (text == lastWords && now - lastWordsAt < SAME_WORDS_AFTER_MS) return;
            lastWords = text;
            lastWordsAt = now;
            Toast.makeText(activity, text, Toast.LENGTH_LONG).show();
        });
    }
}
