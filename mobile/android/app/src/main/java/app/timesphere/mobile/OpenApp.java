package app.timesphere.mobile;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.provider.Settings;
import app.timesphere.mobile.rules.SignInSession;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/** Is this still the session somebody signed in to, or was the app closed since? The rule and its reasons are in SignInSession. */
final class OpenApp {

    private static final String TASKS = "tasks";
    private final Activity activity;
    private final SharedPreferences preferences;
    private final int phoneStart;

    OpenApp(Activity activity) {
        this.activity = activity;
        preferences = activity.getSharedPreferences("session", Context.MODE_PRIVATE);
        phoneStart = Settings.Global.getInt(activity.getContentResolver(), Settings.Global.BOOT_COUNT, 0);
    }

    boolean goesOn() {
        return SignInSession.goesOn(known(), phoneStart, activity.getTaskId(), others());
    }

    void enter() {
        save(SignInSession.enter(known(), phoneStart, activity.getTaskId(), goesOn()));
    }

    void leave() {
        save(SignInSession.leave(known(), phoneStart, activity.getTaskId()));
    }

    private Set<Integer> others() {
        Set<Integer> open = new HashSet<>();
        for (ActivityManager.AppTask task : activity.getSystemService(ActivityManager.class).getAppTasks()) {
            try {
                ActivityManager.RecentTaskInfo info = task.getTaskInfo();
                // One without a screen was left with "back" and is only a picture in the list of open apps.
                if (info.numActivities > 0 && info.id != activity.getTaskId()) open.add(info.id);
            } catch (IllegalArgumentException gone) {
                // It was closed this moment.
            }
        }
        return open;
    }

    private Set<String> known() {
        return preferences.getStringSet(TASKS, Collections.emptySet());
    }

    private void save(Set<String> tasks) {
        // At once: the process can end right after.
        preferences.edit().putStringSet(TASKS, tasks).commit();
    }
}
