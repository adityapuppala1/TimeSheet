package app.timesphere.mobile;

import android.content.Intent;
import android.content.res.Configuration;
import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import java.util.List;

/** The start page (mobile/www), in Capacitor's web view. It opens the last workspace by itself, except when somebody comes to change it. */
public class MainActivity extends BridgeActivity {

    /** Sent by the shortcut "Change workspace" (res/xml/shortcuts.xml). It carries nothing. */
    private static final String CHOOSE = "app.timesphere.mobile.CHOOSE";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(WorkspacePlugin.class);
        super.onCreate(savedInstanceState);
        WorkspaceActivity.colourBars(this);
        WorkspaceActivity.keepOutOfRecents(this);
        // Something drawn over the app could make somebody press a button they don't see. Here such a touch does nothing.
        getBridge().getWebView().setFilterTouchesWhenObscured(true);
        FileSaver.tidyOnce(this, null);
        // Out of the app. Android 12 and newer would only put it aside, and then nobody knows that the person left (SignInSession).
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                new OpenApp(MainActivity.this).leave();
                finish();
            }
        });
        if (savedInstanceState != null) return;
        List<String> workspaces = new WorkspaceStore(this).all();
        if (!workspaces.isEmpty() && !CHOOSE.equals(getIntent().getAction())) WorkspaceActivity.open(this, workspaces.get(0));
    }

    /** Somebody comes back from a workspace: the list may have changed its order. */
    @Override
    public void onResume() {
        super.onResume();
        if (getBridge() != null) getBridge().triggerWindowJSEvent("timesphere:shown");
    }

    @Override
    public void onConfigurationChanged(@NonNull Configuration now) {
        super.onConfigurationChanged(now);
        WorkspaceActivity.colourBars(this);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
    }
}
