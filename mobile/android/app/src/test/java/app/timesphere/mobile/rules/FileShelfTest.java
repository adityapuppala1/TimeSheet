package app.timesphere.mobile.rules;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class FileShelfTest {

    private static final long MB = 1024 * 1024;

    @Rule
    public final TemporaryFolder phone = new TemporaryFolder();

    private long now = 1_800_000_000_000L;
    private FileShelf shelf;

    @Before
    public void before() {
        shelf = new FileShelf(phone.getRoot(), () -> now);
    }

    private File file(String name) throws IOException {
        File file = shelf.empty(name);
        Files.write(file.toPath(), "secret".getBytes(StandardCharsets.UTF_8));
        return file;
    }

    private long left() throws IOException {
        try (var all = Files.walk(phone.getRoot().toPath())) {
            return all.filter(Files::isRegularFile).count();
        }
    }

    @Test
    public void cancelAndSaveLeaveNothing() throws IOException {
        File one = file("payslip.pdf");
        File two = file("payslip.pdf");
        assertNotEquals(one, two);
        shelf.forget(one);
        assertFalse(one.getParentFile().exists());
        assertTrue(two.exists());
        shelf.forget(two);
        shelf.forget(null);
        assertEquals(0, left());
    }

    /** "Open" gives the other app an address. The file must be there for it, also when the app starts again meanwhile, and not for ever. */
    @Test
    public void openedFilesStayForAnHour() throws IOException {
        File opened = shelf.lend(file("payslip.pdf"));
        file("never decided.pdf");
        assertEquals("payslip.pdf", opened.getName());
        now += FileShelf.LENT_FOR_MS - 1000;
        shelf.tidy(Set.of());
        assertTrue(opened.exists());
        assertEquals(1, left());
        now += 2000;
        shelf.tidy(Set.of());
        assertEquals(0, left());
    }

    @Test
    public void openedFilesHaveALimit() throws IOException {
        List<File> opened = new ArrayList<>();
        for (int i = 0; i < FileShelf.LENT_AT_MOST + 2; i++) {
            opened.add(shelf.lend(file(i + ".pdf")));
            now += 1000;
        }
        assertFalse(opened.get(0).exists());
        assertFalse(opened.get(1).exists());
        assertTrue(opened.get(2).exists());
        assertEquals(FileShelf.LENT_AT_MOST, left());
    }

    /** Opened, no app for it, offered again, cancelled. */
    @Test
    public void anOpenedFileCanBeForgotten() throws IOException {
        File opened = shelf.lend(file("x.dwg"));
        assertEquals(opened, shelf.lend(opened));
        shelf.forget(opened);
        assertEquals(0, left());
    }

    /** A workspace is removed. */
    @Test
    public void clearTakesEverything() throws IOException {
        shelf.lend(file("opened.pdf"));
        file("waiting.pdf");
        Files.write(shelf.photo("photo-1.jpg").toPath(), new byte[10]);
        assertEquals(3, left());
        shelf.clear();
        assertEquals(0, left());
    }

    @Test
    public void tidyTakesPhotos() throws IOException {
        Files.write(shelf.photo("photo-1.jpg").toPath(), new byte[10]);
        shelf.tidy(Set.of());
        assertEquals(0, left());
    }

    /** Android ended the app while the person was choosing where to save, or taking a photo. */
    @Test
    public void tidyKeepsWhatIsStillNeeded() throws IOException {
        File saving = file("saving.pdf");
        File photo = shelf.photo("photo-2.jpg");
        Files.write(photo.toPath(), new byte[10]);
        Files.write(shelf.photo("photo-1.jpg").toPath(), new byte[10]);
        file("left behind.pdf");
        shelf.tidy(Set.of(saving, photo));
        assertTrue(saving.exists());
        assertTrue(photo.exists());
        assertEquals(2, left());
    }

    /** Opened, no app for it, and now being saved, for more than an hour. */
    @Test
    public void tidyKeepsAnOldLentFileThatIsBeingSaved() throws IOException {
        File saving = shelf.lend(file("x.dwg"));
        shelf.lend(file("old.pdf"));
        now += FileShelf.LENT_FOR_MS + 1000;
        shelf.tidy(Set.of(saving));
        assertTrue(saving.exists());
        assertEquals(1, left());
    }

    /** A wrong path is never a reason to delete something else. */
    @Test
    public void forgetsOnlyItsOwn() throws IOException {
        File other = phone.newFile("other.txt");
        shelf.forget(other);
        shelf.forget(new File(phone.getRoot(), "downloads/../other.txt"));
        shelf.forget(new File(phone.getRoot(), "downloads/x.txt"));
        assertTrue(other.exists());
    }

    @Test
    public void howLargeAFileMayBe() {
        assertEquals(FileShelf.LARGEST, FileShelf.room(100_000 * MB));
        assertEquals(50 * MB, FileShelf.room(100 * MB));
        assertEquals(0, FileShelf.room(0));
    }

    @Test
    public void notMoreThanSomeFilesAMinute() {
        for (int i = 0; i < FileShelf.A_MINUTE_AT_MOST; i++) assertTrue(shelf.mayTakeAnother());
        assertFalse(shelf.mayTakeAnother());
        now += 59_000;
        assertFalse(shelf.mayTakeAnother());
        now += 2_000;
        assertTrue(shelf.mayTakeAnother());
    }
}
