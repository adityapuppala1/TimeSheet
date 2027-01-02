package app.timesphere.mobile.rules;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.GregorianCalendar;
import java.util.List;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Somebody's day, for the widget on the home screen: what a page may hand over (apps/web/src/lib/home-widget.ts), and until when it may be shown. Everybody
 * who sees the phone can read it, so it has no name, no address and no reason, and there is no place for them: a part this class does not know is left behind, a
 * wrong one refuses the whole. Tested with mobile/rules/widget-cases.json like the iPhone app's DayRecord.swift.
 */
public final class DayRecord {

    public enum Act {
        PUNCH_IN,
        PUNCH_OUT,
        NONE
    }

    /** One kind of leave and the days left of it. */
    public static final class Leave {

        public final String name;
        public final double left;

        private Leave(String name, double left) {
            this.name = name;
            this.left = left;
        }
    }

    public static final int LONGEST = 4096;
    private static final int LEAVE_MOST = 3;
    private static final int NAME_MOST = 24;
    private static final int DAY_MINUTES = 24 * 60;
    private static final long DAY_MS = DAY_MINUTES * 60_000L;
    private static final Pattern DAY = Pattern.compile("(\\d{4})-(\\d{2})-(\\d{2})");
    private static final Pattern ZONE = Pattern.compile("[A-Za-z0-9_+/-]{1,64}");

    public final String day;
    /** The person's own zone: the workspace counts the day, the shift and the punches in it, wherever the phone is. */
    public final TimeZone zone;
    /** Minutes after midnight, or -1: no shift is set. An end at or before the start is on the next morning. */
    public final int shiftStart;
    public final int shiftEnd;
    public final boolean dayOff;
    /** false: nobody expects a punch from this person. */
    public final boolean punches;
    public final Act act;
    /** Milliseconds, or 0. */
    public final long in;
    public final long out;
    public final List<Leave> leave = new ArrayList<>();

    /** null: not a record. */
    public static DayRecord read(String text) {
        if (text == null || text.length() > LONGEST) return null;
        try {
            return new DayRecord(new JSONObject(text));
        } catch (JSONException | IllegalArgumentException e) {
            return null;
        }
    }

    private DayRecord(JSONObject from) throws JSONException {
        need(from.get("v") instanceof Integer && from.getInt("v") == 1);
        day = text(from, "day");
        need(DAY.matcher(day).matches());
        String name = text(from, "zone");
        need(ZONE.matcher(name).matches());
        zone = TimeZone.getTimeZone(name);
        // An unknown name gives GMT.
        need(zone.getID().equals(name));
        // Not the 31st of February.
        need(startsAt() != Long.MIN_VALUE);

        JSONObject shift = part(from, "shift");
        shiftStart = shift == null ? -1 : (int) whole(shift, "start", 0, DAY_MINUTES - 1);
        shiftEnd = shift == null ? -1 : (int) whole(shift, "end", 0, DAY_MINUTES - 1);
        dayOff = from.get("off").equals(Boolean.TRUE);
        need(dayOff || from.get("off").equals(Boolean.FALSE));

        JSONObject punch = part(from, "punch");
        punches = punch != null;
        in = punch == null || punch.isNull("in") ? 0 : whole(punch, "in", startsAt() - DAY_MS, endsAt() + DAY_MS);
        out = punch == null || punch.isNull("out") ? 0 : whole(punch, "out", in, endsAt() + DAY_MS);
        need(out == 0 || in != 0);
        act = punch == null ? Act.NONE : act(text(punch, "act"));
        need(act != Act.PUNCH_IN || in == 0);
        need(act != Act.PUNCH_OUT || (in != 0 && out == 0));

        JSONArray kinds = from.getJSONArray("leave");
        for (int i = 0; i < Math.min(kinds.length(), LEAVE_MOST); i++) {
            JSONObject kind = kinds.getJSONObject(i);
            String called = line(text(kind, "name"));
            need(!called.isEmpty());
            leave.add(new Leave(called, number(kind, "left", -999, 999)));
        }
    }

    /** What the app keeps: put together anew from what was checked, never the text of the page. */
    public String toText() {
        try {
            JSONArray kinds = new JSONArray();
            for (Leave one : leave) kinds.put(new JSONObject().put("name", one.name).put("left", one.left));
            return new JSONObject()
                .put("v", 1)
                .put("day", day)
                .put("zone", zone.getID())
                .put("shift", shiftStart < 0 ? JSONObject.NULL : new JSONObject().put("start", shiftStart).put("end", shiftEnd))
                .put("off", dayOff)
                .put("punch", punches ? new JSONObject().put("act", ACTS[act.ordinal()]).put("in", orNull(in)).put("out", orNull(out)) : JSONObject.NULL)
                .put("leave", kinds)
                .toString();
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Yesterday's shift is never shown as today's. */
    public boolean isShownAt(long now) {
        return now >= startsAt() && now < endsAt();
    }

    public long startsAt() {
        return midnight(0, 0);
    }

    /**
     * Midnight, or for a shift over midnight the middle of the free time after it: until then the workspace counts the old day too
     * (apps/api, attendance-day-status.ts, workDateKeyFor).
     */
    public long endsAt() {
        return midnight(1, shiftStart >= 0 && shiftEnd <= shiftStart ? shiftEnd + (shiftStart - shiftEnd) / 2 : 0);
    }

    /** That many days and minutes after the day began. Long.MIN_VALUE: there is no such day. */
    private long midnight(int days, int minutes) {
        Matcher parts = DAY.matcher(day);
        need(parts.matches());
        Calendar at = new GregorianCalendar(zone);
        at.clear();
        at.setLenient(false);
        at.set(Integer.parseInt(parts.group(1)), Integer.parseInt(parts.group(2)) - 1, Integer.parseInt(parts.group(3)), 12, 0);
        try {
            at.getTimeInMillis();
        } catch (IllegalArgumentException e) {
            return Long.MIN_VALUE;
        }
        // Some days have no midnight, where the clocks change then.
        at.setLenient(true);
        at.add(Calendar.DATE, days);
        at.set(Calendar.HOUR_OF_DAY, minutes / 60);
        at.set(Calendar.MINUTE, minutes % 60);
        return at.getTimeInMillis();
    }

    /* ---------- The parts of a message. JSONObject's own getInt and getString would turn one kind into another. ---------- */

    private static final String[] ACTS = { "in", "out", "none" };

    private static Act act(String name) {
        for (Act one : Act.values()) if (ACTS[one.ordinal()].equals(name)) return one;
        throw new IllegalArgumentException("act");
    }

    private static Object orNull(long at) {
        return at == 0 ? JSONObject.NULL : at;
    }

    private static void need(boolean right) {
        if (!right) throw new IllegalArgumentException("record");
    }

    private static JSONObject part(JSONObject from, String name) throws JSONException {
        return from.isNull(name) ? null : from.getJSONObject(name);
    }

    private static String text(JSONObject from, String name) throws JSONException {
        Object value = from.get(name);
        need(value instanceof String);
        return (String) value;
    }

    private static double number(JSONObject from, String name, double least, double most) throws JSONException {
        Object value = from.get(name);
        need(value instanceof Number);
        double number = ((Number) value).doubleValue();
        // Written so that "not a number" is refused too.
        need(number >= least && number <= most);
        return number;
    }

    private static long whole(JSONObject from, String name, long least, long most) throws JSONException {
        double number = number(from, name, least, most);
        need(number == Math.rint(number));
        return (long) number;
    }

    /** One short line without hidden characters. */
    private static String line(String text) {
        String clean = text.replaceAll("[\\p{C}\\p{Z}]+", " ").trim();
        if (clean.codePointCount(0, clean.length()) <= NAME_MOST) return clean;
        return clean.substring(0, clean.offsetByCodePoints(0, NAME_MOST - 1)).trim() + "\u2026";
    }
}
