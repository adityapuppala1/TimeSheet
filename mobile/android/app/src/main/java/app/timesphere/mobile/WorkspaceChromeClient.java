package app.timesphere.mobile;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Message;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.GeolocationPermissions;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.Toast;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import app.timesphere.mobile.WorkspaceStore.Permission;
import app.timesphere.mobile.rules.NavigationRules;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.EnumSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.Consumer;

/** What a page asks the phone for: files, a photo, the camera, the location, a new window. Everything for the chosen origin only. */
final class WorkspaceChromeClient extends WebChromeClient {

    private static final long HELPER_LIVES_MS = 10_000;
    private static final long SAY_AGAIN_MS = 10_000;
    /** More than anybody sends at once. Older ones go. */
    private static final int PHOTOS_AT_MOST = 20;
    static final String TAKING = "photo_being_taken";
    /** A question that comes up just when somebody taps must not be answered by that tap. */
    private static final long NO_ANSWER_BEFORE_MS = 500;
    /** What a page says it takes. More, or longer, comes from no honest one, and Android ends an app that hands over a megabyte of text. */
    private static final int TYPES_AT_MOST = 100;
    private static final int LONGEST_TYPE = 100;

    private final WorkspaceActivity activity;
    private final String workspace;
    private final WorkspaceStore store;
    private final ActivityResultLauncher<Intent> chooseFiles;
    private final ActivityResultLauncher<Uri> takePhoto;
    private final ActivityResultLauncher<String[]> askPermission;
    private ValueCallback<Uri[]> files;
    /** While the camera app is open. */
    private File taking;
    private final List<File> photos = new ArrayList<>();
    private Consumer<Boolean> permissionAnswer;
    /** The question about this workspace that is on the screen, and what follows its answer. */
    private AlertDialog question;
    private Consumer<Boolean> questionAnswer;
    /** Somebody went back instead of answering. That is no answer to remember, but a page may not ask again and again either. */
    private final Set<Permission> notNow = EnumSet.noneOf(Permission.class);
    private WebView helper;
    private long saidAt;
    /** A video over the whole screen, and what tells the page that it is over. */
    private View fullScreen;
    private CustomViewCallback fullScreenEnd;

    WorkspaceChromeClient(WorkspaceActivity activity, String workspace, Bundle state) {
        this.activity = activity;
        this.workspace = workspace;
        store = new WorkspaceStore(activity);
        String path = state == null ? null : state.getString(TAKING);
        if (path != null) taking = new File(path);
        chooseFiles = activity.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> giveFiles(chosen(result.getData())));
        takePhoto = activity.registerForActivityResult(new ActivityResultContracts.TakePicture(), taken -> {
            File file = taking;
            taking = null;
            // After Android made the screen anew no page waits for it any more.
            boolean wanted = taken && file != null && files != null;
            if (!wanted && file != null) {
                photos.remove(file);
                file.delete();
            }
            giveFiles(wanted ? new Uri[] { FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", file) } : null);
        });
        askPermission = activity.registerForActivityResult(new ActivityResultContracts.RequestMultiplePermissions(), answers -> {
            Consumer<Boolean> waiting = permissionAnswer;
            permissionAnswer = null;
            // For the location, the rough one is enough.
            if (waiting != null) waiting.accept(answers.containsValue(true));
            if (!answers.containsValue(true)) say(answers.containsKey(Manifest.permission.CAMERA) ? R.string.camera_not_allowed : R.string.location_not_allowed);
        });
    }

    @Override
    public void onProgressChanged(WebView web, int percent) {
        activity.showProgress(percent);
    }

    void keep(Bundle state) {
        if (taking != null) state.putString(TAKING, taking.getPath());
    }

    /**
     * The screen goes: no question, no helper and no photo stays behind.
     *
     * @param forGood false: Android makes the screen anew in a moment, and the camera app may still be writing its photo
     */
    void close(boolean forGood) {
        leaveFullScreen();
        closeQuestion();
        closeHelper();
        for (File one : photos) if (forGood || !one.equals(taking)) one.delete();
        if (forGood && taking != null) taking.delete();
        photos.clear();
    }

    /** true: dealt with. Otherwise the web view writes what pages say into the phone's log, and that can be anything. */
    @Override
    public boolean onConsoleMessage(ConsoleMessage message) {
        return !BuildConfig.DEBUG;
    }

    /* ---------- A video over the whole screen ---------- */

    /** Without these two a web view has no full screen button that works, neither for a video of the workspace nor for a YouTube player. */
    @Override
    public void onShowCustomView(View view, CustomViewCallback done) {
        if (fullScreen != null || !activity.isInside()) {
            done.onCustomViewHidden();
            return;
        }
        fullScreen = view;
        fullScreenEnd = done;
        view.setBackgroundColor(0xFF000000);
        // Over everything, also over the room that is left free for the bars.
        ((ViewGroup) activity.getWindow().getDecorView()).addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        WindowInsetsControllerCompat bars = bars();
        bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        bars.hide(WindowInsetsCompat.Type.systemBars());
        view.setKeepScreenOn(true);
    }

    @Override
    public void onHideCustomView() {
        leaveFullScreen();
    }

    /** true: there was a video over the whole screen, and the page is back as it was. */
    boolean leaveFullScreen() {
        View shown = fullScreen;
        if (shown == null) return false;
        CustomViewCallback done = fullScreenEnd;
        fullScreen = null;
        fullScreenEnd = null;
        shown.setKeepScreenOn(false);
        ((ViewGroup) activity.getWindow().getDecorView()).removeView(shown);
        bars().show(WindowInsetsCompat.Type.systemBars());
        done.onCustomViewHidden();
        return true;
    }

    private WindowInsetsControllerCompat bars() {
        return WindowCompat.getInsetsController(activity.getWindow(), activity.getWindow().getDecorView());
    }

    /* ---------- What a page says in a window of its own ---------- */

    /** Such a window looks like the app itself. A page of another site gets none, and a frame of another site neither. */
    private boolean mayTalk(String url) {
        return activity.isInside() && NavigationRules.isInside(workspace, url);
    }

    @Override
    public boolean onJsAlert(WebView web, String url, String text, JsResult result) {
        if (mayTalk(url)) return super.onJsAlert(web, url, text, result);
        result.cancel();
        return true;
    }

    @Override
    public boolean onJsConfirm(WebView web, String url, String text, JsResult result) {
        if (mayTalk(url)) return super.onJsConfirm(web, url, text, result);
        result.cancel();
        return true;
    }

    @Override
    public boolean onJsPrompt(WebView web, String url, String text, String first, JsPromptResult result) {
        if (mayTalk(url)) return super.onJsPrompt(web, url, text, first, result);
        result.cancel();
        return true;
    }

    @Override
    public boolean onJsBeforeUnload(WebView web, String url, String text, JsResult result) {
        if (mayTalk(url)) return super.onJsBeforeUnload(web, url, text, result);
        // It may leave without a question.
        result.confirm();
        return true;
    }

    /* ---------- Permissions, asked at the moment a page needs them ---------- */

    /**
     * Two questions, because they are about different things. The app's own: may this workspace? Asked once, remembered, changed on the start page. The phone's:
     * may the app at all? A yes there alone would hold for every workspace somebody adds later.
     */
    private void needFor(Permission permission, int words, int refused, Consumer<Boolean> then, String... permissions) {
        Boolean allowed = store.allowed(workspace, permission);
        if (allowed == null && (question != null || notNow.contains(permission))) then.accept(false);
        else if (allowed == null) {
            questionAnswer = then;
            question = new AlertDialog.Builder(activity)
                .setTitle(activity.getString(words, Uri.parse(workspace).getAuthority()))
                .setMessage(R.string.ask_details)
                .setPositiveButton(R.string.allow, (dialog, which) -> {
                    store.allow(workspace, permission, true);
                    question = null;
                    need(takeAnswer(), permissions);
                })
                .setNegativeButton(R.string.dont_allow, (dialog, which) -> {
                    store.allow(workspace, permission, false);
                    question = null;
                    takeAnswer().accept(false);
                })
                .setOnCancelListener(dialog -> {
                    notNow.add(permission);
                    question = null;
                    takeAnswer().accept(false);
                })
                .create();
            // Nobody presses "Allow" through something another app draws over it.
            question.getWindow().getDecorView().setFilterTouchesWhenObscured(true);
            question.show();
            onlyAfterAMoment(question.getButton(DialogInterface.BUTTON_POSITIVE));
            onlyAfterAMoment(question.getButton(DialogInterface.BUTTON_NEGATIVE));
        } else if (allowed) need(then, permissions);
        else {
            say(refused);
            then.accept(false);
        }
    }

    /** The person said yes for this workspace, and the phone allows the app at least the rough location. Then a page gets it without a question. */
    boolean mayLocate() {
        return Boolean.TRUE.equals(store.allowed(workspace, Permission.LOCATION))
            && (ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED);
    }

    static void onlyAfterAMoment(Button button) {
        button.setEnabled(false);
        button.postDelayed(() -> button.setEnabled(true), NO_ANSWER_BEFORE_MS);
    }

    private Consumer<Boolean> takeAnswer() {
        Consumer<Boolean> then = questionAnswer;
        questionAnswer = null;
        return then == null ? allowed -> {} : then;
    }

    /** The page is gone or does not want to know any more. It is told no, but nothing is remembered: a web view that gets no answer never asks for the location again. */
    void closeQuestion() {
        if (question == null) return;
        question.dismiss();
        question = null;
        takeAnswer().accept(false);
    }

    @Override
    public void onPermissionRequestCanceled(PermissionRequest request) {
        closeQuestion();
    }

    @Override
    public void onGeolocationPermissionsHidePrompt() {
        closeQuestion();
    }

    private void need(Consumer<Boolean> then, String... permissions) {
        for (String permission : permissions) {
            if (ContextCompat.checkSelfPermission(activity, permission) == PackageManager.PERMISSION_GRANTED) {
                then.accept(true);
                return;
            }
        }
        if (permissionAnswer != null) {
            then.accept(false);
            return;
        }
        permissionAnswer = then;
        askPermission.launch(permissions);
    }

    /** The picture of the camera for the face check. Sound and everything else is refused: the web app does not use it. */
    @Override
    public void onPermissionRequest(PermissionRequest request) {
        boolean camera = Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
        if (!camera || !activity.isInside() || !NavigationRules.isInside(workspace, request.getOrigin().toString())) {
            request.deny();
            return;
        }
        needFor(Permission.CAMERA, R.string.ask_camera, R.string.camera_refused, allowed -> {
            if (allowed) request.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
            else request.deny();
        }, Manifest.permission.CAMERA);
    }

    @Override
    public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback answer) {
        if (!activity.isInside() || !NavigationRules.isInside(workspace, origin)) {
            answer.invoke(origin, false, false);
            return;
        }
        needFor(Permission.LOCATION, R.string.ask_location, R.string.location_refused, allowed -> answer.invoke(origin, allowed, false), Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION);
    }

    /* ---------- Files to upload ---------- */

    @Override
    public boolean onShowFileChooser(WebView web, ValueCallback<Uri[]> callback, FileChooserParams wanted) {
        giveFiles(null);
        if (!activity.isInside()) return false;
        files = callback;
        Set<String> types = typesOf(wanted.getAcceptTypes());
        boolean pictures = types.isEmpty() || types.stream().anyMatch(type -> type.startsWith("image/") || type.equals("*/*"));
        boolean camera = pictures && activity.getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY);
        boolean several = wanted.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
        if (!camera) choose(types, several);
        else if (wanted.isCaptureEnabled()) photograph();
        else {
            CharSequence[] ways = { activity.getText(R.string.take_photo), activity.getText(R.string.choose_file) };
            new AlertDialog.Builder(activity)
                .setItems(ways, (dialog, which) -> {
                    if (which == 0) photograph();
                    else choose(types, several);
                })
                .setOnCancelListener(dialog -> giveFiles(null))
                .show();
        }
        return true;
    }

    /** A page says ".pdf" or "image/*" or both, also in one string with commas. */
    private static Set<String> typesOf(String[] accepted) {
        Set<String> types = new LinkedHashSet<>();
        for (String entry : accepted) {
            for (String part : entry.split(",")) {
                String one = part.trim().toLowerCase(Locale.ROOT);
                if (one.isEmpty()) continue;
                if (one.length() > LONGEST_TYPE || types.size() >= TYPES_AT_MOST) return new LinkedHashSet<>();
                String type = one.startsWith(".") ? MimeTypeMap.getSingleton().getMimeTypeFromExtension(one.substring(1)) : one;
                // An ending the phone does not know: then everything can be chosen, and the web app checks it.
                types.add(type == null || !type.contains("/") ? "*/*" : type);
            }
        }
        if (types.contains("*/*")) {
            boolean pictures = types.stream().anyMatch(type -> type.startsWith("image/"));
            types.clear();
            if (!pictures) types.add("*/*");
        }
        return types;
    }

    private void choose(Set<String> types, boolean several) {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, several);
        intent.setType(types.size() == 1 ? types.iterator().next() : "*/*");
        if (types.size() > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
        try {
            chooseFiles.launch(intent);
        } catch (ActivityNotFoundException e) {
            giveFiles(null);
        }
    }

    private void photograph() {
        need(allowed -> {
            if (!allowed) {
                giveFiles(null);
                return;
            }
            String name = "photo-" + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(new Date()) + ".jpg";
            try {
                File file = FileSaver.shelf(activity).photo(name);
                photos.add(file);
                if (photos.size() > PHOTOS_AT_MOST) photos.remove(0).delete();
                Uri place = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", file);
                taking = file;
                takePhoto.launch(place);
            } catch (ActivityNotFoundException | IOException e) {
                taking = null;
                giveFiles(null);
            }
        }, Manifest.permission.CAMERA);
    }

    /** Only what another app hands over as content. A file:// or one of our own addresses would let that app have the app's private files sent. */
    private Uri[] chosen(Intent data) {
        if (data == null) return null;
        List<Uri> found = new ArrayList<>();
        ClipData several = data.getClipData();
        if (several != null) for (int i = 0; i < several.getItemCount(); i++) found.add(several.getItemAt(i).getUri());
        else found.add(data.getData());
        found.removeIf(uri -> uri == null || !"content".equals(uri.getScheme()) || uri.getAuthority() == null || uri.getAuthority().contains(activity.getPackageName()));
        return found.isEmpty() ? null : found.toArray(new Uri[0]);
    }

    private void giveFiles(Uri[] chosen) {
        ValueCallback<Uri[]> waiting = files;
        files = null;
        if (waiting != null) waiting.onReceiveValue(chosen);
    }

    /* ---------- Links that open a new window ---------- */

    /**
     * A web view that never shows, runs or loads anything: it only learns where the new window wants to go, and then it ends. A form that is sent to a new
     * window has no address to pass on, only what it sends, so it is refused and nothing leaves the phone.
     */
    @Override
    public boolean onCreateWindow(WebView web, boolean dialog, boolean byPerson, Message result) {
        if (!byPerson || !activity.isInside()) return false;
        closeHelper();
        WebView probe = helper = new WebView(activity);
        probe.setWebViewClient(new WebViewClient() {
            private boolean told;

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!told && request.isForMainFrame()) {
                    told = true;
                    activity.openWindow(request.getUrl().toString());
                }
                closeSoon(view, 0);
                return true;
            }

            /** Not on the main thread. */
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                closeSoon(view, 0);
                return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null, new ByteArrayInputStream(new byte[0]));
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                closeSoon(view, 0);
                return true;
            }
        });
        ((WebView.WebViewTransport) result.obj).setWebView(probe);
        result.sendToTarget();
        closeSoon(probe, HELPER_LIVES_MS);
        return true;
    }

    /** Not view.post: that waits until the view is on the screen, and this one never is. */
    private void closeSoon(WebView view, long wait) {
        activity.getWindow().getDecorView().postDelayed(() -> {
            if (helper == view) closeHelper();
        }, wait);
    }

    private void closeHelper() {
        WebView old = helper;
        helper = null;
        if (old != null) old.destroy();
    }

    private void say(int text) {
        // A page can ask without end. The same words once in a while are enough.
        long now = SystemClock.elapsedRealtime();
        if (saidAt != 0 && now - saidAt < SAY_AGAIN_MS) return;
        saidAt = now;
        Toast.makeText(activity, text, Toast.LENGTH_LONG).show();
    }
}
