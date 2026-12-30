package app.timesphere.mobile.rules;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** The cases are in mobile/rules/cases.json, which the iPhone app's tests read too. */
public class RulesTest {

    private static List<JSONObject> cases(String name) throws Exception {
        try (InputStream in = RulesTest.class.getResourceAsStream("/cases.json")) {
            assertNotNull("mobile/rules is on the test class path", in);
            JSONArray found = new JSONObject(new String(in.readAllBytes(), StandardCharsets.UTF_8)).getJSONArray(name);
            assertTrue(found.length() > 20);
            List<JSONObject> items = new ArrayList<>();
            for (int i = 0; i < found.length(); i++) items.add(found.getJSONObject(i));
            return items;
        }
    }

    private static String answer(String typed, boolean allowHttp) {
        try {
            return WorkspaceAddress.toOrigin(typed, allowHttp);
        } catch (WorkspaceAddress.Refused refused) {
            return refused.problem.name();
        }
    }

    @Test
    public void addresses() throws Exception {
        for (JSONObject item : cases("addresses")) {
            String typed = item.getString("typed");
            String release = item.has("origin") ? item.getString("origin") : item.getString("error");
            assertEquals("release: " + typed, release, answer(typed, false));
            assertEquals("debug: " + typed, item.optString("debug", release), answer(typed, true));
        }
    }

    /** Where a debug build takes a bad certificate and plain http. */
    @Test
    public void development() throws Exception {
        for (JSONObject item : cases("development")) {
            String host = item.getString("host");
            assertEquals(host, item.getBoolean("is"), WorkspaceAddress.isDevelopmentHost(host));
        }
        assertFalse(WorkspaceAddress.isDevelopmentHost(null));
    }

    @Test
    public void nothingAndVeryLong() {
        assertEquals("EMPTY", answer(null, false));
        assertEquals("INVALID", answer("a".repeat(3000), false));
        assertEquals("INVALID", answer("a".repeat(64) + ".example.com", false));
        assertEquals("INVALID", answer("abc.".repeat(70) + "example", false));
    }

    /** What the app opens must be what the navigation rules call inside, or the first page would be refused. */
    @Test
    public void everyAcceptedAddressIsInsideItself() throws Exception {
        for (JSONObject item : cases("addresses")) {
            String origin = item.optString("origin", null);
            if (origin == null) continue;
            assertEquals(origin, NavigationRules.originOf(origin));
            assertEquals(NavigationRules.Where.INSIDE, NavigationRules.forPage(origin, origin + "/app"));
        }
    }

    @Test
    public void navigation() throws Exception {
        for (JSONObject item : cases("navigation")) {
            String at = item.getString("at");
            String url = item.getString("url");
            assertEquals("page: " + url, item.getString("page"), NavigationRules.forPage(at, url).name());
            assertEquals("frame: " + url, item.getString("frame"), NavigationRules.forFrame(at, url).name());
        }
        assertEquals(NavigationRules.Where.BLOCKED, NavigationRules.forPage("https://a.example", null));
        assertEquals(NavigationRules.Where.BLOCKED, NavigationRules.forFrame("https://a.example", null));
        assertNull(NavigationRules.originOf(null));
    }

    @Test
    public void fileNames() {
        assertEquals("payslip.pdf", FileNames.safe("payslip.pdf"));
        assertEquals("passwd", FileNames.safe("../../etc/passwd"));
        assertEquals("x.pdf", FileNames.safe("C:\\temp\\x.pdf"));
        assertEquals("invoicefdp.exe", FileNames.safe("invoice\u202Efdp.exe"));
        assertEquals("a_b_c.txt", FileNames.safe("a:b?c.txt"));
        assertEquals("file", FileNames.safe(".."));
        assertEquals("file", FileNames.safe(null));
        assertEquals("htaccess", FileNames.safe(".htaccess"));
        assertTrue(FileNames.safe("ä".repeat(400) + ".pdf").length() <= 100);
        assertTrue(FileNames.safe("ä".repeat(400) + ".pdf").endsWith(".pdf"));
        // Storage counts bytes, and at most 255.
        for (String letter : new String[] { "a", "ä", "給", "\uD83D\uDE00" }) {
            String name = FileNames.safe(letter.repeat(300_000) + ".pdf");
            assertTrue(name.getBytes(StandardCharsets.UTF_8).length <= 180);
            assertTrue(name.endsWith(letter + ".pdf"));
        }
        assertEquals("file", FileNames.safe(".".repeat(1_000_000)));
    }

    @Test
    public void namesFromAHeader() {
        assertEquals("Pay slip.pdf", FileNames.fromHeader("attachment; filename=\"Pay slip.pdf\"", "https://a.example/api/x"));
        assertEquals("Gehalt März.pdf", FileNames.fromHeader("attachment; filename=\"x.pdf\"; filename*=UTF-8''Gehalt%20M%C3%A4rz.pdf", "https://a.example/api/x"));
        assertEquals("plain.csv", FileNames.fromHeader("attachment; filename=plain.csv", "https://a.example/api/x"));
        assertEquals("scan 1.pdf", FileNames.fromHeader(null, "https://a.example/uploads/scan%201.pdf?sig=abc"));
        assertEquals("bad%.pdf", FileNames.fromHeader("", "https://a.example/uploads/bad%.pdf"));
    }
}
