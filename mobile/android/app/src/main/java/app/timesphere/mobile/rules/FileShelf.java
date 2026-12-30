package app.timesphere.mobile.rules;

import java.io.File;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Deque;
import java.util.Set;
import java.util.UUID;
import java.util.function.LongSupplier;
import java.util.regex.Pattern;

/**
 * Where a workspace's files wait in the app's own cache, and how long. Plain Java, so that the unit tests run it as it is.
 *
 * downloads/&lt;random&gt;/name: waits for the person's decision. Gone as soon as there is one.
 * downloads/open/&lt;random&gt;/name: given to another app with "Open". That app may read it later, so it stays for an hour, even if this app starts again.
 * photos/name: taken for an upload.
 */
public final class FileShelf {

    /** The largest file a workspace takes itself has 50 MB. */
    public static final long LARGEST = 200L * 1024 * 1024;
    public static final long LENT_FOR_MS = 60L * 60 * 1000;
    public static final int LENT_AT_MOST = 10;
    public static final int A_MINUTE_AT_MOST = 10;
    private static final Pattern RANDOM = Pattern.compile("[0-9a-f-]{36}");

    private final File waiting;
    private final File lent;
    private final File photos;
    private final LongSupplier clock;
    private final Deque<Long> taken = new ArrayDeque<>();

    public FileShelf(File cache, LongSupplier clock) {
        waiting = new File(cache, "downloads");
        lent = new File(waiting, "open");
        photos = new File(cache, "photos");
        this.clock = clock;
    }

    /** How large a new file may be: never more than half of what is free, so that the phone keeps working. */
    public static long room(long free) {
        return Math.min(LARGEST, Math.max(0, free) / 2);
    }

    /** A page can ask again and again. */
    public synchronized boolean mayTakeAnother() {
        long now = clock.getAsLong();
        while (!taken.isEmpty() && Math.abs(now - taken.peekFirst()) >= 60_000) taken.removeFirst();
        if (taken.size() >= A_MINUTE_AT_MOST) return false;
        taken.addLast(now);
        return true;
    }

    /** A place for a new file. Each has its own folder, so two with the same name are no problem. */
    public File empty(String name) throws IOException {
        dropOldLent();
        return new File(newFolder(waiting), name);
    }

    public File photo(String name) throws IOException {
        if (!photos.isDirectory() && !photos.mkdirs()) throw new IOException("no folder");
        return new File(photos, name);
    }

    /** Before another app gets it. Answers where the file is from now on. */
    public File lend(File file) throws IOException {
        if (lent.equals(file.getParentFile().getParentFile())) return file;
        File folder = newFolder(lent);
        File there = new File(folder, file.getName());
        if (!file.renameTo(there)) throw new IOException("not moved");
        forget(file);
        // Each one was opened by the person, so the oldest are those they are done with.
        folder.setLastModified(clock.getAsLong());
        File[] all = byAge();
        for (int i = 0; i < all.length - LENT_AT_MOST; i++) delete(all[i]);
        return there;
    }

    /** The person decided: saved, or not wanted. */
    public void forget(File file) {
        File folder = file == null ? null : file.getParentFile();
        if (folder == null || !RANDOM.matcher(folder.getName()).matches()) return;
        if (waiting.equals(folder.getParentFile()) || lent.equals(folder.getParentFile())) delete(folder);
    }

    /**
     * When the app starts: everything except what another app may still be reading.
     *
     * @param keep files that are still needed, because Android ended the app while the person was saving one or taking a photo
     */
    public void tidy(Set<File> keep) {
        File[] taken = photos.listFiles();
        if (taken != null) for (File one : taken) if (!keep.contains(one)) delete(one);
        File[] folders = waiting.listFiles();
        if (folders != null) for (File one : folders) if (!one.equals(lent) && !holds(one, keep)) delete(one);
        for (File one : byAge()) if (isOld(one) && !holds(one, keep)) delete(one);
    }

    private static boolean holds(File folder, Set<File> keep) {
        for (File one : keep) if (folder.equals(one.getParentFile())) return true;
        return false;
    }

    /** A workspace was removed. */
    public void clear() {
        delete(photos);
        delete(waiting);
    }

    private void dropOldLent() {
        for (File one : byAge()) if (isOld(one)) delete(one);
    }

    private boolean isOld(File folder) {
        // Both ways: somebody may set the phone's clock back.
        return Math.abs(clock.getAsLong() - folder.lastModified()) >= LENT_FOR_MS;
    }

    private File[] byAge() {
        File[] all = lent.listFiles();
        if (all == null) return new File[0];
        Arrays.sort(all, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        return all;
    }

    private static File newFolder(File in) throws IOException {
        File folder = new File(in, UUID.randomUUID().toString());
        if (!folder.mkdirs()) throw new IOException("no folder");
        return folder;
    }

    private static void delete(File file) {
        File[] inside = file.listFiles();
        if (inside != null) for (File one : inside) delete(one);
        file.delete();
    }
}
