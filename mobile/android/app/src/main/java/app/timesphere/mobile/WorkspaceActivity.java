package app.timesphere.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.drawable.Animatable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import app.timesphere.mobile.rules.NavigationRules;
import java.util.Collections;

/**
 * One workspace: its own web app, at its own address, in a plain web view.
 *
 * SECURITY. This web view is not Capacitor's: no plugin and no bridge exists here. A page can reach three things, which the web view
 * gives to this one origin: TimeSphereFiles (FileSaver) takes files, TimeSphereKey (PhoneKey) signs in after a finger or a face, TimeSphereWidget (DayBridge)
 * takes the day for the home screen. The page can't leave the origin (WorkspaceWebClient), read files of the phone, load
 * unencrypted parts into an encrypted page, or use the camera or the location without the person's yes (WorkspaceChromeClient).
 */
public class WorkspaceActivity extends AppCompatActivity {

    private static final String ORIGIN = "origin";
    private static final String PAGE = "page";
    /** In an intent: to the punch, not to the first page. */
    private static final String PUNCH = "punch";
    /** Whether the rule of who is still signed in (OpenApp) has been applied. */
    private boolean entered;
    /** The browser's name for the app. The web app looks for it, to leave out what can't work here (apps/web/src/lib/pwa/install.ts). */
    private static final String AGENT = " TimeSphereApp/" + BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + "; " + BuildConfig.BUILT_AT + ")";
    /** Longer addresses than any honest one: Android ends an app that hands over a megabyte of text. */
    private static final int LONGEST_ADDRESS = 16 * 1024;
    private static final int LONGEST_SHOWN = 100;
    /** A second page of another site so soon after the first: the workspace's own first page leads there. */
    private static final long STRAYED_AGAIN_MS = 15_000;
    /** After "Cancel" a page may not ask again at once to open something outside the app. */
    private static final long LEAVE_AGAIN_MS = 30_000;

    private String workspace;
    private WebView web;
    private FileSaver saver;
    private PhoneKey key;
    private View problem;
    private ProgressBar progress;
    private WorkspaceChromeClient chrome;
    private boolean strayed;
    private long strayedAt;
    private AlertDialog leaving;
    private long stayedAt;

    static void open(Context context, String origin) {
        context.startActivity(new Intent(context, WorkspaceActivity.class).putExtra(ORIGIN, origin));
    }

    /** From the widget. If the workspace is open already, its page goes there by itself, so that it can ask about something typed and not saved (onNewIntent). */
    static void openPunch(Context context, String origin) {
        int flags = Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP;
        context.startActivity(new Intent(context, WorkspaceActivity.class).putExtra(ORIGIN, origin).putExtra(PUNCH, true).addFlags(flags));
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        workspace = getIntent().getStringExtra(ORIGIN);
        WorkspaceStore store = new WorkspaceStore(this);
        if (!store.has(workspace)) {
            finish();
            return;
        }
        store.putFirst(workspace);
        DayStore.keepOnly(this, workspace);
        keepOutOfRecents(this);

        EdgeToEdge.enable(this);
        setContentView(R.layout.workspace);
        problem = findViewById(R.id.problem);
        progress = findViewById(R.id.progress);
        findViewById(R.id.try_again).setOnClickListener(view -> tryAgain());
        findViewById(R.id.change).setOnClickListener(view -> finish());
        keepClearOfBars(findViewById(R.id.root));

        FileSaver.tidyOnce(this, state);
        saver = new FileSaver(this, workspace, state);
        web = new WebView(this);
        ((FrameLayout) findViewById(R.id.page)).addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setUp(web, state);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // A video over the whole screen ends first.
                if (chrome.leaveFullScreen()) return;
                // At the first page: back to the list of workspaces, and from there out of the app.
                if (problem.getVisibility() != View.VISIBLE && web.canGoBack()) web.goBack();
                else finish();
            }
        });

        String page = state == null ? null : state.getString(PAGE);
        boolean goesBack = NavigationRules.isInside(workspace, page);
        // "Remember me" not ticked means signed out when the browser is closed. A web view would keep such cookies for ever, so a new start ends them.
        // Not when Android brings the app back after it needed the memory: then nobody closed it.
        OpenApp app = new OpenApp(this);
        if (app.goesOn()) {
            app.enter();
            entered = true;
            web.loadUrl(goesBack ? page : start(getIntent()));
            return;
        }
        CookieManager.getInstance().removeSessionCookies(done -> {
            if (isDestroyed()) return;
            app.enter();
            entered = true;
            // Asked now: the widget may have been pressed meanwhile (onNewIntent).
            web.loadUrl(goesBack ? page : start(getIntent()));
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setUp(WebView web, Bundle state) {
        web.setBackgroundColor(ContextCompat.getColor(this, R.color.page));
        // Something drawn over the app could make somebody press a button they don't see. Here such a touch does nothing.
        web.setFilterTouchesWhenObscured(true);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        // The preview of the face check starts by itself, as in a browser.
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUseWideViewPort(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setUserAgentString(settings.getUserAgentString() + AGENT);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);

        web.setWebViewClient(new WorkspaceWebClient(this, workspace));
        chrome = new WorkspaceChromeClient(this, workspace, state);
        web.setWebChromeClient(chrome);
        web.setDownloadListener((url, agent, header, type, length) -> saver.onDownload(url, type));
        saver.listen(web);
        key = new PhoneKey(this, workspace);
        key.listen(web);
        new DayBridge(this, workspace).listen(web);
        sayWhetherLocationIsAllowed(web);
    }

    /**
     * Home asks for the location by itself, for the weather, and says why while the question is open. A web view can't tell a page whether a question will
     * come, so the app does. When a permission is taken back, Android ends the app, so this holds for as long as this screen lives.
     */
    private void sayWhetherLocationIsAllowed(WebView web) {
        if (!chrome.mayLocate() || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        WebViewCompat.addDocumentStartJavaScript(web, "window.timeSphereLocation = true;", Collections.singleton(workspace));
    }

    private String home() {
        return workspace + "/app";
    }

    private String start(Intent intent) {
        return intent.getBooleanExtra(PUNCH, false) ? workspace + NavigationRules.PUNCH_PATH : home();
    }

    /** The widget's button, while this is open. */
    @Override
    protected void onNewIntent(@NonNull Intent intent) {
        super.onNewIntent(intent);
        if (web == null) return;
        if (workspace.equals(intent.getStringExtra(ORIGIN))) {
            // Nothing is loaded before the cookies of an ended session are gone. Then the first page is this one.
            if (entered) web.loadUrl(start(intent));
            else setIntent(intent);
            return;
        }
        // Another workspace was opened after this one, elsewhere.
        finish();
        startActivity(new Intent(intent).setFlags(0));
    }

    String userAgent() {
        return web.getSettings().getUserAgentString();
    }

    /* ---------- Where to go ---------- */

    void goHome() {
        web.post(() -> web.loadUrl(home()));
    }

    /** Is the page on the screen one of the workspace? Everything a page asks for depends on it. */
    boolean isInside() {
        return !strayed && NavigationRules.isInside(workspace, web.getUrl());
    }

    /** A page of another site began in here, whatever the way. Nothing of it is shown, and it gets nothing. */
    void strayed() {
        strayed = true;
        web.setVisibility(View.INVISIBLE);
        web.stopLoading();
        long now = SystemClock.elapsedRealtime();
        boolean again = strayedAt != 0 && now - strayedAt < STRAYED_AGAIN_MS;
        strayedAt = now;
        if (again) showProblem(R.string.strayed_title, R.string.strayed_text);
        else goHome();
    }

    /**
     * true: it was dealt with here, and the web view must not open it.
     *
     * @param tapped a tap of the person led here, also by way of a redirect
     */
    boolean route(String url, boolean tapped) {
        switch (NavigationRules.forPage(workspace, url)) {
            case INSIDE:
                return false;
            case BROWSER:
            case APP:
                leave(url, tapped);
                return true;
            case SIGN_ON:
                explainSignOn();
                return true;
            case WORKSPACES:
                finish();
                return true;
            default:
                return true;
        }
    }

    /** A link for a new window. The app has one window: files are fetched, pages open in it, everything else goes outside. */
    void openWindow(String url) {
        // Only a tap makes one (WorkspaceChromeClient.onCreateWindow).
        if (route(url, true)) return;
        String path = Uri.parse(url).getPath();
        if (path != null && (path.startsWith("/uploads/") || path.startsWith("/api/"))) saver.fetch(url, null);
        else web.loadUrl(url);
    }

    /**
     * The browser, the mail app or the dialler. After a tap they open at once. A page that wants it by itself gets a question on the screen: usually nobody asked
     * for it, but the tap can also be too long ago for the web view, when the server took its time (the way to a payment page).
     */
    void leave(String url, boolean tapped) {
        if (tapped) {
            openOutside(url);
            return;
        }
        boolean stayed = stayedAt != 0 && SystemClock.elapsedRealtime() - stayedAt < LEAVE_AGAIN_MS;
        if (leaving != null || stayed || isFinishing() || isDestroyed()) return;
        String to = NavigationRules.originOf(url);
        if (to == null) to = url.length() > LONGEST_SHOWN ? url.substring(0, LONGEST_SHOWN) + "\u2026" : url;
        leaving = new AlertDialog.Builder(this)
            .setTitle(R.string.leave_title)
            .setMessage(to)
            .setPositiveButton(R.string.open, (dialog, which) -> openOutside(url))
            .setNegativeButton(R.string.cancel, (dialog, which) -> stayedAt = SystemClock.elapsedRealtime())
            .setOnCancelListener(dialog -> stayedAt = SystemClock.elapsedRealtime())
            .setOnDismissListener(dialog -> leaving = null)
            .create();
        leaving.getWindow().getDecorView().setFilterTouchesWhenObscured(true);
        leaving.show();
        WorkspaceChromeClient.onlyAfterAMoment(leaving.getButton(DialogInterface.BUTTON_POSITIVE));
    }

    private void openOutside(String url) {
        try {
            if (url.length() > LONGEST_ADDRESS) throw new ActivityNotFoundException();
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, R.string.no_app_for_link, Toast.LENGTH_LONG).show();
        }
    }

    private void explainSignOn() {
        new AlertDialog.Builder(this)
            .setTitle(R.string.sign_on_title)
            .setMessage(R.string.sign_on_text)
            .setPositiveButton(R.string.open_browser, (dialog, which) -> openOutside(workspace + "/login"))
            .setNegativeButton(R.string.close, null)
            .show();
    }

    /* ---------- Loading, and when it fails ---------- */

    void showProgress(int percent) {
        progress.setProgress(percent);
        progress.setVisibility(percent < 100 ? View.VISIBLE : View.GONE);
    }

    void showProblem(int title, int text) {
        String host = Uri.parse(workspace).getAuthority();
        ((TextView) findViewById(R.id.problem_title)).setText(getString(title, host));
        ((TextView) findViewById(R.id.problem_text)).setText(text);
        // The picture says "no connection": not for the other problems.
        ImageView picture = findViewById(R.id.problem_picture);
        picture.setVisibility(title == R.string.offline_title ? View.VISIBLE : View.GONE);
        problem.setVisibility(View.VISIBLE);
        web.setVisibility(View.INVISIBLE);
        move(picture, title == R.string.offline_title);
    }

    /** Standing still where the person asked the phone for less movement. */
    private static void move(ImageView picture, boolean on) {
        if (!(picture.getDrawable() instanceof Animatable)) return;
        Animatable moving = (Animatable) picture.getDrawable();
        boolean calm = Settings.Global.getFloat(picture.getContext().getContentResolver(), Settings.Global.ANIMATOR_DURATION_SCALE, 1) == 0;
        if (on && !calm) moving.start();
        else moving.stop();
    }

    /** Another page begins. What the one before asked for is not to be answered any more. */
    void pageStarted() {
        chrome.closeQuestion();
        key.closeQuestion();
    }

    void pageLoaded(boolean well) {
        // What the web view keeps in memory about sign-in is written down, so that it survives the app being ended.
        CookieManager.getInstance().flush();
        if (!well) return;
        // The way back must not lead to the other site.
        if (strayed) web.clearHistory();
        strayed = false;
        move(findViewById(R.id.problem_picture), false);
        problem.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
    }

    /**
     * The server gives a new key at each renewal of a sign-in and ends the sign-in when an old one comes back. The web view writes cookies down only now
     * and then, so an empty battery at the wrong moment would sign the person out. Called from any thread.
     */
    void saveSignInSoon() {
        web.postDelayed(() -> CookieManager.getInstance().flush(), 2000);
        web.postDelayed(() -> CookieManager.getInstance().flush(), 8000);
    }

    private void tryAgain() {
        if (NavigationRules.isInside(workspace, web.getUrl())) web.reload();
        else goHome();
    }

    /* ---------- The phone ---------- */

    /** Under the bars, the camera hole and the keyboard is only the background, never a part of the page. */
    private void keepClearOfBars(View root) {
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            Insets free = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            view.setPadding(free.left, free.top, free.right, free.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        colourBars(this);
    }

    /** The list of open apps shows a picture of each. From here on it is empty: payslips and sign-in pages are nobody else's business. */
    static void keepOutOfRecents(Activity activity) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) activity.setRecentsScreenshotEnabled(false);
    }

    /**
     * The same before Android 13, which has no switch for it: while the app is not in front, no picture of it can be taken at all. Not the whole time, because
     * people may take screenshots of their own pages. First thing in onPause: the flag has to reach Android before the next app is in front. That is
     * usual, not promised, so an old phone can still be too quick.
     */
    static void coverWhenAway(Activity activity, boolean away) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return;
        if (away) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    /** The clock and the signs beside it: dark on a light page, light on a dark one. */
    static void colourBars(Activity activity) {
        boolean dark = (activity.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(activity.getWindow(), activity.getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(!dark);
        bars.setAppearanceLightNavigationBars(!dark);
    }

    /** Light or dark changed while a page is open. It stays as it is, with everything typed in it, so the app's own parts are painted here. */
    @Override
    public void onConfigurationChanged(@NonNull Configuration now) {
        super.onConfigurationChanged(now);
        if (web == null) return;
        colourBars(this);
        int page = ContextCompat.getColor(this, R.color.page);
        findViewById(R.id.root).setBackgroundColor(page);
        problem.setBackgroundColor(page);
        web.setBackgroundColor(page);
        ((TextView) findViewById(R.id.problem_title)).setTextColor(ContextCompat.getColor(this, R.color.text));
        ((TextView) findViewById(R.id.problem_text)).setTextColor(ContextCompat.getColor(this, R.color.text_soft));
        Button again = findViewById(R.id.try_again);
        // Not setBackgroundResource: it does nothing when the number of the picture is the same.
        again.setBackground(ContextCompat.getDrawable(this, R.drawable.button));
        again.setTextColor(ContextCompat.getColor(this, R.color.on_primary));
        ((Button) findViewById(R.id.change)).setTextColor(ContextCompat.getColor(this, R.color.primary));
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle state) {
        super.onSaveInstanceState(state);
        if (web == null) return;
        String page = web.getUrl();
        if (page != null && page.length() <= LONGEST_ADDRESS) state.putString(PAGE, page);
        saver.keep(state);
        chrome.keep(state);
    }

    @Override
    protected void onResume() {
        super.onResume();
        coverWhenAway(this, false);
        if (web != null) web.onResume();
    }

    @Override
    protected void onPause() {
        coverWhenAway(this, true);
        if (web != null) {
            web.onPause();
            CookieManager.getInstance().flush();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (leaving != null) leaving.dismiss();
        if (web != null) {
            chrome.close(isFinishing());
            key.closeQuestion();
            saver.close(isFinishing());
            ((ViewGroup) web.getParent()).removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }
}
