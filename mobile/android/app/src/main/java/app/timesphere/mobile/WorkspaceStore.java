package app.timesphere.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;

/**
 * The workspaces somebody added on this phone, the last one opened first, and whether each may use the camera and the location. No name, no sign-in, nothing
 * from inside a workspace.
 */
final class WorkspaceStore {

    /** Asked for each workspace on its own: the phone's own question is about the whole app, and a yes there would hold for every server. */
    enum Permission {
        CAMERA,
        LOCATION
    }

    private static final String LIST = "workspaces";
    private final SharedPreferences preferences;

    WorkspaceStore(Context context) {
        preferences = context.getSharedPreferences("workspaces", Context.MODE_PRIVATE);
    }

    List<String> all() {
        List<String> origins = new ArrayList<>();
        try {
            JSONArray saved = new JSONArray(preferences.getString(LIST, "[]"));
            for (int i = 0; i < saved.length(); i++) origins.add(saved.getString(i));
        } catch (JSONException broken) {
            origins.clear();
        }
        return origins;
    }

    boolean has(String origin) {
        return origin != null && all().contains(origin);
    }

    /** Adds it, or moves it to the front. */
    void putFirst(String origin) {
        List<String> origins = all();
        origins.remove(origin);
        origins.add(0, origin);
        save(origins);
    }

    void remove(String origin) {
        List<String> origins = all();
        origins.remove(origin);
        save(origins);
        for (Permission one : Permission.values()) allow(origin, one, null);
    }

    /** null: not asked yet. */
    Boolean allowed(String origin, Permission permission) {
        String key = key(origin, permission);
        return preferences.contains(key) ? Boolean.valueOf(preferences.getBoolean(key, false)) : null;
    }

    void allow(String origin, Permission permission, Boolean allowed) {
        SharedPreferences.Editor change = preferences.edit();
        if (allowed == null) change.remove(key(origin, permission));
        else change.putBoolean(key(origin, permission), allowed);
        change.apply();
    }

    private static String key(String origin, Permission permission) {
        return permission.name() + " " + origin;
    }

    private void save(List<String> origins) {
        preferences.edit().putString(LIST, new JSONArray(origins).toString()).apply();
    }
}
