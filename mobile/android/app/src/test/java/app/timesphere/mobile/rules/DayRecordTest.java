package app.timesphere.mobile.rules;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** The cases are in mobile/rules/widget-cases.json, which the iPhone app's tests read too. */
public class DayRecordTest {

    private static List<JSONObject> cases(String name) throws Exception {
        try (InputStream in = DayRecordTest.class.getResourceAsStream("/widget-cases.json")) {
            assertNotNull("mobile/rules is on the test class path", in);
            JSONArray found = new JSONObject(new String(in.readAllBytes(), StandardCharsets.UTF_8)).getJSONArray(name);
            assertTrue(found.length() > 5);
            List<JSONObject> items = new ArrayList<>();
            for (int i = 0; i < found.length(); i++) items.add(found.getJSONObject(i));
            return items;
        }
    }

    @Test
    public void whatMayBeShownAndUntilWhen() throws Exception {
        TimeZone before = TimeZone.getDefault();
        try {
            // Wherever the phone is.
            for (String phone : new String[] { "UTC", "Pacific/Kiritimati", "America/Los_Angeles" }) {
                TimeZone.setDefault(TimeZone.getTimeZone(phone));
                for (JSONObject item : cases("good")) check(item);
            }
        } finally {
            TimeZone.setDefault(before);
        }
    }

    private static void check(JSONObject item) throws Exception {
        String name = item.getString("name");
        DayRecord taken = DayRecord.read(item.getJSONObject("record").toString());
        assertNotNull(name, taken);
        // What the app writes down says the same when it is read again.
        DayRecord kept = DayRecord.read(taken.toText());
        assertNotNull(name, kept);
        assertEquals(name, taken.toText(), kept.toText());
        for (DayRecord record : new DayRecord[] { taken, kept }) {
            assertEquals(name, item.getLong("ends"), record.endsAt());
            assertEquals(name, DayRecord.Act.values()[List.of("in", "out", "none").indexOf(item.getString("act"))], record.act);
            JSONArray shown = item.getJSONArray("shown");
            for (int i = 0; i < shown.length(); i++) assertTrue(name + " at " + shown.getLong(i), record.isShownAt(shown.getLong(i)));
            JSONArray old = item.getJSONArray("old");
            for (int i = 0; i < old.length(); i++) assertFalse(name + " at " + old.getLong(i), record.isShownAt(old.getLong(i)));
            JSONArray leave = item.optJSONArray("leave");
            if (leave == null) continue;
            assertEquals(name, leave.length(), record.leave.size());
            for (int i = 0; i < leave.length(); i++) {
                assertEquals(name, leave.getJSONArray(i).getString(0), record.leave.get(i).name);
                assertEquals(name, leave.getJSONArray(i).getDouble(1), record.leave.get(i).left, 0);
            }
        }
    }

    @Test
    public void whatIsRefused() throws Exception {
        for (JSONObject one : cases("refused")) {
            assertNull(one.getString("name"), DayRecord.read(one.getJSONObject("record").toString()));
        }
        assertNull(DayRecord.read(null));
        assertNull(DayRecord.read("no record"));
        assertNull(DayRecord.read("[]"));
        assertNull(DayRecord.read(" ".repeat(DayRecord.LONGEST + 1)));
    }

    /** Nothing but the known parts is kept: no name, no address and no reason can come along. */
    @Test
    public void keepsNothingElse() throws Exception {
        for (JSONObject item : cases("good")) {
            JSONObject kept = new JSONObject(DayRecord.read(item.getJSONObject("record").toString()).toText());
            Set<String> parts = new HashSet<>();
            kept.keys().forEachRemaining(parts::add);
            assertEquals(Set.of("v", "day", "zone", "shift", "off", "punch", "leave"), parts);
        }
    }
}
