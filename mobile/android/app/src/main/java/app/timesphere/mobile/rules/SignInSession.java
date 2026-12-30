package app.timesphere.mobile.rules;

import java.util.HashSet;
import java.util.Set;

/**
 * "Remember me" not ticked means signed out when the app is closed. A web view would keep such cookies for ever, so the app has to know when it was closed.
 * That is when the person went back out of it, took it from the list of open apps, or turned the phone off. It is not when Android ended the process, when
 * the shortcut "Change workspace" made the screens anew, or when another app started this one a second time.
 *
 * What all of these leave alone is the task, the app's entry in the list of open apps. So the tasks that belong to the session are written down, with the
 * number of the phone's start, because task numbers begin again after it. Plain Java, so that the unit tests run it as it is.
 */
public final class SignInSession {

    private SignInSession() {}

    private static String name(int phoneStart, int task) {
        return phoneStart + "/" + task;
    }

    /** @param open the app's other tasks that have a screen */
    public static boolean goesOn(Set<String> known, int phoneStart, int task, Set<Integer> open) {
        if (known.contains(name(phoneStart, task))) return true;
        for (int other : open) if (known.contains(name(phoneStart, other))) return true;
        return false;
    }

    /** A workspace opens in this task. What to write down. */
    public static Set<String> enter(Set<String> known, int phoneStart, int task, boolean goesOn) {
        Set<String> now = goesOn ? new HashSet<>(known) : new HashSet<>();
        now.add(name(phoneStart, task));
        return now;
    }

    /** The person went back out of this task. What to write down. */
    public static Set<String> leave(Set<String> known, int phoneStart, int task) {
        Set<String> now = new HashSet<>(known);
        now.remove(name(phoneStart, task));
        return now;
    }
}
