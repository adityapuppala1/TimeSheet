package app.timesphere.mobile;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.SharedPreferences;
import app.timesphere.mobile.rules.DayRecord;
import java.util.List;

/**
 * The one record the widget shows (DayRecord), of the workspace opened last, and when it came. In the app's own folder, which no other app reads and no backup takes.
 * Written at once each time: a record that somebody had removed must not be there again after the app was ended.
 */
@SuppressLint("ApplySharedPref")
final class DayStore {

    private static final String ORIGIN = "origin";
    private static final String RECORD = "record";
    private static final String AT = "at";
    /** The day of the last record is over, and the person still wants the widget. */
    private static final String WAITING = "waiting";

    private DayStore() {}

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("day", Context.MODE_PRIVATE);
    }

    /** null: there is none, or its day is over. Such a one is deleted here. */
    static DayRecord read(Context context) {
        SharedPreferences kept = preferences(context);
        String text = kept.getString(RECORD, null);
        if (text == null) return null;
        DayRecord record = DayRecord.read(text);
        if (record != null && record.isShownAt(System.currentTimeMillis())) return record;
        kept.edit().remove(RECORD).remove(AT).putBoolean(WAITING, true).commit();
        return null;
    }

    static long cameAt(Context context) {
        return preferences(context).getLong(AT, 0);
    }

    static boolean isWaiting(Context context) {
        return preferences(context).getBoolean(WAITING, false);
    }

    /** Only from the workspace opened last: another one may still be open behind it. */
    static boolean put(Context context, String origin, DayRecord record) {
        List<String> workspaces = new WorkspaceStore(context).all();
        if (workspaces.isEmpty() || !workspaces.get(0).equals(origin)) return false;
        preferences(context).edit().clear().putString(ORIGIN, origin).putString(RECORD, record.toText()).putLong(AT, System.currentTimeMillis()).commit();
        DayWidget.draw(context);
        return true;
    }

    /** Signed out, switched off, or the workspace was removed. */
    static void forget(Context context, String origin) {
        if (origin.equals(preferences(context).getString(ORIGIN, null))) clear(context);
    }

    /** Another workspace is opened: what the one before handed over goes. */
    static void keepOnly(Context context, String origin) {
        String of = preferences(context).getString(ORIGIN, null);
        if (of != null && !of.equals(origin)) clear(context);
    }

    static void clear(Context context) {
        preferences(context).edit().clear().commit();
        DayWidget.draw(context);
    }
}
