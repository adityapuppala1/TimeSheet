package app.timesphere.mobile;

import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.os.Build;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.lifecycle.Lifecycle;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import app.timesphere.mobile.rules.DayRecord;
import app.timesphere.mobile.rules.NavigationRules;
import java.util.Collections;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The page of a workspace hands over the person's day for the widget, and takes it back (TimeSphereWidget, apps/web/src/lib/home-widget.ts). The web view gives
 * this to that one origin only, and only its main frame is heard. A page learns whether the widget is on the home screen, nothing else; it can't read a record.
 * Nothing is kept while there is no widget.
 */
final class DayBridge {

    private static final String NAME = "TimeSphereWidget";
    /** The phone's own question to add the widget: a page may not ask it again at once. */
    private static final long ASK_AGAIN_MS = 10_000;

    private final WorkspaceActivity activity;
    private final String workspace;
    private long askedAt;

    DayBridge(WorkspaceActivity activity, String workspace) {
        this.activity = activity;
        this.workspace = workspace;
    }

    void listen(WebView web) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(web, NAME, Collections.singleton(workspace), (view, message, origin, mainFrame, reply) -> {
            if (!mainFrame || !workspace.equals(NavigationRules.originOf(origin.toString()))) return;
            if (message.getType() != WebMessageCompat.TYPE_STRING) return;
            String text = message.getData();
            if (text == null || text.length() > DayRecord.LONGEST) return;
            try {
                take(new JSONObject(text), reply);
            } catch (JSONException | StackOverflowError e) {
                // Not a message of the web app: nobody waits for an answer.
            }
        });
    }

    private void take(JSONObject message, JavaScriptReplyProxy reply) throws JSONException {
        boolean ok = true;
        switch (message.optString("kind")) {
            case "state":
                break;
            case "show":
                ok = show(message.optJSONObject("day"));
                break;
            case "clear":
                DayStore.forget(activity, workspace);
                break;
            case "add":
                ok = add();
                break;
            default:
                ok = false;
        }
        reply.postMessage(new JSONObject().put("id", message.optInt("id")).put("ok", ok).put("placed", DayWidget.isPlaced(activity)).put("canAdd", canAdd()).toString());
    }

    private boolean show(JSONObject day) {
        DayRecord record = day == null ? null : DayRecord.read(day.toString());
        return record != null && record.isShownAt(System.currentTimeMillis()) && DayWidget.isPlaced(activity) && DayStore.put(activity, workspace, record);
    }

    private boolean canAdd() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && activity.getSystemService(AppWidgetManager.class).isRequestPinAppWidgetSupported();
    }

    /** The phone asks the person, and the person decides. */
    private boolean add() {
        long now = SystemClock.elapsedRealtime();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !canAdd() || (askedAt != 0 && now - askedAt < ASK_AGAIN_MS)) return false;
        if (!activity.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) return false;
        askedAt = now;
        return activity.getSystemService(AppWidgetManager.class).requestPinAppWidget(new ComponentName(activity, DayWidget.class), null, null);
    }
}
