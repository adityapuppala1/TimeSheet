package app.timesphere.mobile;

import android.webkit.CookieManager;
import android.webkit.WebStorage;
import androidx.webkit.WebStorageCompat;
import androidx.webkit.WebViewFeature;
import app.timesphere.mobile.rules.WorkspaceAddress;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * What the bundled start page may ask for. Only that page has it: it runs in MainActivity's web view, which never opens another address. The
 * workspaces run in WorkspaceActivity, which has no Capacitor bridge at all.
 */
@CapacitorPlugin(name = "Workspace")
public class WorkspacePlugin extends Plugin {

    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private WorkspaceStore store;

    @Override
    public void load() {
        store = new WorkspaceStore(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        network.shutdownNow();
    }

    @PluginMethod
    public void list(PluginCall call) {
        JSObject answer = new JSObject();
        answer.put("workspaces", new JSArray(store.all()));
        JSObject permissions = new JSObject();
        for (String origin : store.all()) {
            JSObject given = new JSObject();
            for (WorkspaceStore.Permission one : WorkspaceStore.Permission.values()) {
                Boolean said = store.allowed(origin, one);
                if (said != null) given.put(one.name(), said.booleanValue());
            }
            permissions.put(origin, given);
        }
        answer.put("permissions", permissions);
        answer.put("debug", BuildConfig.DEBUG);
        answer.put("version", BuildConfig.VERSION_NAME);
        answer.put("build", String.valueOf(BuildConfig.VERSION_CODE));
        answer.put("builtAt", BuildConfig.BUILT_AT);
        call.resolve(answer);
    }

    /** Checks an address and remembers it. Answers {origin} or rejects with a code the page turns into words. */
    @PluginMethod
    public void add(PluginCall call) {
        String origin;
        try {
            origin = WorkspaceAddress.toOrigin(call.getString("address"), BuildConfig.DEBUG);
        } catch (WorkspaceAddress.Refused refused) {
            call.reject(refused.problem.name(), refused.problem.name());
            return;
        }
        network.execute(() -> {
            WorkspaceCheck.Answer answer = WorkspaceCheck.ask(origin);
            JSObject details = new JSObject();
            details.put("origin", origin);
            if (answer.sentTo != null) details.put("sentTo", answer.sentTo);
            if (!answer.code.equals("OK")) {
                call.reject(answer.code, answer.code, details);
                return;
            }
            store.putFirst(origin);
            call.resolve(details);
        });
    }

    @PluginMethod
    public void open(PluginCall call) {
        String origin = call.getString("origin");
        if (!store.has(origin)) {
            call.reject("INVALID", "INVALID");
            return;
        }
        getActivity().runOnUiThread(() -> {
            WorkspaceActivity.open(getActivity(), origin);
            call.resolve();
        });
    }

    /** Changes an answer somebody gave to "Allow ... to use the camera?". No "allowed": the workspace has to ask again. */
    @PluginMethod
    public void permit(PluginCall call) {
        String origin = call.getString("origin");
        try {
            WorkspaceStore.Permission permission = WorkspaceStore.Permission.valueOf(call.getString("permission", ""));
            if (store.has(origin)) {
                store.allow(origin, permission, call.getBoolean("allowed"));
                call.resolve();
                return;
            }
        } catch (IllegalArgumentException e) {
            // Below.
        }
        call.reject("INVALID", "INVALID");
    }

    /** Forgets the address, its permissions, its sign-in key, the day on the widget, all files that wait here, and what the web view keeps of it, the sign-in included. */
    @PluginMethod
    public void remove(PluginCall call) {
        String origin = call.getString("origin");
        if (!store.has(origin)) {
            call.reject("INVALID", "INVALID");
            return;
        }
        store.remove(origin);
        PhoneKey.forget(getContext(), origin);
        DayStore.forget(getContext(), origin);
        // Of all workspaces: a file does not say where it is from, and none is waiting for a decision while this page is on the screen.
        FileSaver.shelf(getContext()).clear();
        getActivity().runOnUiThread(() -> {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
                WebStorageCompat.deleteBrowsingDataForSite(WebStorage.getInstance(), origin, call::resolve);
                return;
            }
            // An older web view can't delete the cookies of one site, so all go: signing in once more is better than a sign-in left behind.
            WebStorage.getInstance().deleteOrigin(origin);
            CookieManager.getInstance().removeAllCookies(done -> call.resolve());
        });
    }
}
