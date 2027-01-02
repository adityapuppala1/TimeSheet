package app.timesphere.mobile;

import android.app.ActivityManager;
import android.content.Intent;
import android.content.res.Configuration;
import android.os.Bundle;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.WindowCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.util.List;

/** The start page (mobile/www), in Capacitor's web view. It opens the last workspace by itself, except when somebody comes to change it. */
public class MainActivity extends BridgeActivity {

    /** Sent by the shortcut "Change workspace" (res/xml/shortcuts.xml). It carries nothing. */
    private static final String CHOOSE = "app.timesphere.mobile.CHOOSE";
    /** Sent by the widget (DayWidget): to the punch of the workspace opened last. It carries nothing either, so it does no harm from another app. */
    static final String PUNCH = "app.timesphere.mobile.PUNCH";

    private boolean passing;
    private boolean ready;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(WorkspacePlugin.class);
        // The app is open already, and the widget or the icon put this screen over it, because the two start it with different words. It must not begin anew.
        passing = savedInstanceState == null && !isTaskRoot() && isOwnTask() && !CHOOSE.equals(getIntent().getAction());
        super.onCreate(savedInstanceState);
        if (passing) {
            if (PUNCH.equals(getIntent().getAction())) openLast(true);
            finish();
            return;
        }
        colourBars();
        WorkspaceActivity.keepOutOfRecents(this);
        // Something drawn over the app could make somebody press a button they don't see. Here such a touch does nothing.
        getBridge().getWebView().setFilterTouchesWhenObscured(true);
        // The page's process ended, for lack of memory for example. Without this the whole app would end (WorkspaceWebClient does the same).
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView web, RenderProcessGoneDetail detail) {
                recreate();
                return true;
            }
        });
        FileSaver.tidyOnce(this, null);
        // Out of the app. Android 12 and newer would only put it aside, and then nobody knows that the person left (SignInSession).
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                new OpenApp(MainActivity.this).leave();
                finish();
            }
        });
        ready = true;
        if (savedInstanceState == null && !CHOOSE.equals(getIntent().getAction())) openLast(PUNCH.equals(getIntent().getAction()));
    }

    /** Another app can also take this screen into its own task. Then nothing of this app is below it. */
    private boolean isOwnTask() {
        for (ActivityManager.AppTask task : getSystemService(ActivityManager.class).getAppTasks()) {
            try {
                if (task.getTaskInfo().id == getTaskId()) return true;
            } catch (IllegalArgumentException gone) {
                // It was closed this moment.
            }
        }
        return false;
    }

    /** The start page is not needed then. */
    @Override
    protected void load() {
        if (!passing) super.load();
    }

    private void openLast(boolean punch) {
        List<String> workspaces = new WorkspaceStore(this).all();
        if (workspaces.isEmpty()) return;
        if (punch) WorkspaceActivity.openPunch(this, workspaces.get(0));
        else WorkspaceActivity.open(this, workspaces.get(0));
    }

    /** Somebody comes back from a workspace: the list may have changed its order. */
    @Override
    public void onResume() {
        super.onResume();
        WorkspaceActivity.coverWhenAway(this, false);
        if (getBridge() != null) getBridge().triggerWindowJSEvent("timesphere:shown");
    }

    @Override
    public void onPause() {
        WorkspaceActivity.coverWhenAway(this, true);
        super.onPause();
    }

    /** As everywhere in the app, but the clock stands on the dark head of the page by day as well. */
    private void colourBars() {
        WorkspaceActivity.colourBars(this);
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView()).setAppearanceLightStatusBars(false);
    }

    @Override
    public void onConfigurationChanged(@NonNull Configuration now) {
        super.onConfigurationChanged(now);
        colourBars();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        // While it is being made, Capacitor calls this for the first intent too.
        if (ready && PUNCH.equals(intent.getAction())) openLast(true);
    }
}
