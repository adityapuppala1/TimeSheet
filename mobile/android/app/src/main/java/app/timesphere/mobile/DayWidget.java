package app.timesphere.mobile;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.text.format.DateFormat;
import android.util.TypedValue;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;
import app.timesphere.mobile.rules.DayRecord;
import java.text.DecimalFormat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

/**
 * "My day" on the home screen: the shift, the punch and the leave that is left, as the workspace's page handed them over (DayBridge, DayStore). It asks no server
 * and holds no sign-in. Its button opens the app at the punch, by the app's own start (MainActivity), and never punches: that can need a face, a place or a reason.
 *
 * It is drawn anew when a page hands something over, when its size changes, after a start of the phone (Android asks for it), and when the day is over. For the
 * last one an alarm is enough that waits until the phone is awake anyway: nobody reads the widget before.
 */
public class DayWidget extends AppWidgetProvider {

    private static final String DAY_OVER = "app.timesphere.mobile.DAY_OVER";
    /** The shortest Android allows without the right to exact alarms. */
    private static final long ABOUT_MS = 10 * 60_000;
    /** In dp, both sides together (in the row above and below only 12). */
    private static final int EDGES = 28;
    private static final long NOON_MS = 12 * 60 * 60_000;
    private static final int[] ROWS = { R.id.leave_1, R.id.leave_2, R.id.leave_3 };
    private static final int[] NAMES = { R.id.leave_1_name, R.id.leave_2_name, R.id.leave_3_name };
    private static final int[] LEFT = { R.id.leave_1_left, R.id.leave_2_left, R.id.leave_3_left };

    static boolean isPlaced(Context context) {
        return placed(context).length > 0;
    }

    private static int[] placed(Context context) {
        return AppWidgetManager.getInstance(context).getAppWidgetIds(new ComponentName(context, DayWidget.class));
    }

    static void draw(Context context) {
        int[] widgets = placed(context);
        if (widgets.length == 0) return;
        DayRecord record = DayStore.read(context);
        wakeWhenOver(context, record);
        for (int id : widgets) draw(context, id, record);
    }

    /* ---------- What Android says ---------- */

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (DAY_OVER.equals(action) || Intent.ACTION_TIME_CHANGED.equals(action) || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) draw(context);
        else super.onReceive(context, intent);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgets) {
        draw(context);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        draw(context, id, DayStore.read(context));
    }

    /** The last widget was taken from the home screen: nobody looks at the record any more. */
    @Override
    public void onDisabled(Context context) {
        wakeWhenOver(context, null);
        DayStore.clear(context);
    }

    private static void wakeWhenOver(Context context, DayRecord record) {
        Intent over = new Intent(context, DayWidget.class).setAction(DAY_OVER);
        PendingIntent wake = PendingIntent.getBroadcast(context, 0, over, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        if (record == null) alarms.cancel(wake);
        else alarms.setWindow(AlarmManager.RTC, record.endsAt(), ABOUT_MS, wake);
    }

    /* ---------- The sizes ---------- */

    private static void draw(Context context, int id, DayRecord record) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        Bundle options = manager.getAppWidgetOptions(id);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            List<SizeF> sizes = options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES);
            if (sizes != null && !sizes.isEmpty()) {
                Map<SizeF, RemoteViews> views = new HashMap<>();
                for (SizeF size : sizes) views.put(size, views(context, record, size.getWidth(), size.getHeight()));
                manager.updateAppWidget(id, new RemoteViews(views));
                return;
            }
        }
        RemoteViews upright = views(context, record, options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH), options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT));
        RemoteViews sideways = views(context, record, options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH), options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT));
        manager.updateAppWidget(id, new RemoteViews(sideways, upright));
    }

    /** What is inside the edges, in dp, as if the letters had their usual size: with larger ones there is room for less, and the button and the punch stay. */
    private static RemoteViews views(Context context, DayRecord record, float width, float height) {
        float letters = Math.max(1, context.getResources().getConfiguration().fontScale);
        // A host that has not said its size yet says 0.
        float wide = ((width > 0 ? width : 180) - EDGES) / letters;
        float high = ((height > 0 ? height : 180) - EDGES) / letters;
        // The button: as many lines as its words need, and at least as high as a finger needs.
        float words = wide - 20 / letters;
        float button = Math.max(48 / letters, 19 * (words >= 118 ? 1 : words >= 70 ? 2 : 3) + 12 / letters);
        RemoteViews views = record == null ? nothing(context, wide, high - button) : day(context, record, wide, high, high - button);
        views.setOnClickPendingIntent(android.R.id.background, open(context, false));
        return views;
    }

    private static RemoteViews nothing(Context context, float wide, float room) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_nothing);
        String text = context.getString(DayStore.isWaiting(context) ? R.string.widget_waiting : R.string.widget_off);
        views.setTextViewText(R.id.text, text);
        show(views, R.id.text, room >= 10 + 19 * Math.ceil(text.length() * 7.5 / wide));
        views.setOnClickPendingIntent(R.id.open, open(context, false));
        return views;
    }

    private static RemoteViews day(Context context, DayRecord record, float wide, float high, float below) {
        boolean row = high < 102 && wide >= 232;
        boolean twoColumns = high >= 122 && high < 232 && wide >= 232 && !record.leave.isEmpty();
        RemoteViews views = new RemoteViews(context.getPackageName(), row ? R.layout.widget_row : twoColumns ? R.layout.widget_wide : R.layout.widget_tall);
        // How wide a line may be, and the height still free: the button has its share first, then the punch, the shift, the date and the leave.
        float line = row ? (wide - 12) / 2 : twoColumns ? (wide - 16) / 2 : wide;
        float room = row ? high + 16 : below;

        // "Not punched in yet" on a day off would sound like a reproach.
        int punchHigh = line >= 185 ? 19 : line >= 110 ? 36 : 53;
        boolean hasPunch = record.punches && !(record.dayOff && record.in == 0) && room >= punchHigh;
        if (hasPunch) room -= punchHigh;
        views.setTextViewText(R.id.punch, punch(context, record));
        views.setTextViewCompoundDrawablesRelative(R.id.punch, record.in != 0 && record.out == 0 ? R.drawable.widget_in : R.drawable.widget_out, 0, 0, 0);
        show(views, R.id.punch, hasPunch);

        boolean large = line >= 155;
        int shiftHigh = large ? 25 : line >= 134 ? 21 : 41;
        boolean hasShift = (record.dayOff || record.shiftStart >= 0) && room >= shiftHigh;
        if (hasShift) room -= shiftHigh;
        views.setTextViewTextSize(R.id.shift, TypedValue.COMPLEX_UNIT_SP, large ? 18 : 15);

        boolean hasDate = room >= 18;
        if (hasDate) room -= 18;
        SimpleDateFormat date = new SimpleDateFormat(DateFormat.getBestDateTimePattern(Locale.getDefault(), "EEEdMMM"), Locale.getDefault());
        date.setTimeZone(record.zone);
        // Noon: on the same day whatever the clocks do. The day of the record, not the phone's.
        views.setTextViewText(R.id.date, date.format(new Date(record.startsAt() + NOON_MS)));
        show(views, R.id.date, hasDate);

        if (record.dayOff) {
            views.setTextViewText(R.id.shift, context.getString(R.string.widget_day_off));
            views.setContentDescription(R.id.shift, null);
        } else if (hasShift) {
            String start = clock(context, record.shiftStart * 60_000L, TimeZone.getTimeZone("UTC"));
            String end = clock(context, record.shiftEnd * 60_000L, TimeZone.getTimeZone("UTC"));
            views.setTextViewText(R.id.shift, context.getString(R.string.widget_shift, start, end));
            views.setContentDescription(R.id.shift, context.getString(R.string.widget_shift_spoken, start, end));
        }
        show(views, R.id.shift, hasShift);

        // Beside the day it has the whole height; below it, what is left.
        int rows = row ? 0 : Math.max(0, Math.min(record.leave.size(), (int) (((twoColumns ? below : room - 12) - 18) / 22)));
        if (rows > 0 && !twoColumns) room -= 30 + 22 * rows;
        for (int i = 0; i < ROWS.length; i++) {
            show(views, ROWS[i], i < rows);
            if (i >= rows) continue;
            DayRecord.Leave one = record.leave.get(i);
            String left = new DecimalFormat("0.##").format(one.left);
            views.setTextViewText(NAMES[i], one.name);
            views.setTextViewText(LEFT[i], left);
            views.setContentDescription(LEFT[i], context.getString(R.string.widget_left_spoken, left));
        }
        show(views, R.id.leave, rows > 0);

        views.setTextViewText(R.id.updated, context.getString(R.string.widget_updated, clock(context, DayStore.cameAt(context), record.zone)));
        show(views, R.id.updated, !row && hasDate && room >= 25);

        views.setTextViewText(R.id.open, context.getString(label(record.act)));
        views.setOnClickPendingIntent(R.id.open, open(context, record.act != DayRecord.Act.NONE));
        return views;
    }

    /* ---------- Words ---------- */

    private static String punch(Context context, DayRecord record) {
        if (record.in == 0) return context.getString(R.string.widget_not_in);
        return context.getString(record.out == 0 ? R.string.widget_in : R.string.widget_out, clock(context, record.out == 0 ? record.in : record.out, record.zone));
    }

    private static int label(DayRecord.Act act) {
        if (act == DayRecord.Act.NONE) return R.string.widget_open;
        return act == DayRecord.Act.PUNCH_IN ? R.string.widget_open_in : R.string.widget_open_out;
    }

    /** With 12 or 24 hours, as the phone is set. */
    private static String clock(Context context, long at, TimeZone zone) {
        java.text.DateFormat format = DateFormat.getTimeFormat(context);
        format.setTimeZone(zone);
        // "9:00" and "AM" stay on one line.
        return format.format(new Date(at)).replace(' ', '\u00a0');
    }

    private static void show(RemoteViews views, int id, boolean on) {
        views.setViewVisibility(id, on ? View.VISIBLE : View.GONE);
    }

    /* ---------- The way into the app ---------- */

    /** As the icon does, or to the punch. It carries nothing else, and nobody who gets hold of it can change it. */
    private static PendingIntent open(Context context, boolean punch) {
        Intent app = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (punch) app.setAction(MainActivity.PUNCH);
        else app.setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        return PendingIntent.getActivity(context, 0, app, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
