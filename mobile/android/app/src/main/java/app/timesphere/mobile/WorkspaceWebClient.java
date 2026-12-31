package app.timesphere.mobile;

import android.graphics.Bitmap;
import android.net.http.SslError;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import app.timesphere.mobile.rules.NavigationRules;
import app.timesphere.mobile.rules.NavigationRules.Where;
import java.io.ByteArrayInputStream;

/**
 * Keeps the page on the workspace's own origin. Asked at three places, because no single one of them sees every way a page can move:
 * shouldOverrideUrlLoading (links, scripts and redirects), shouldInterceptRequest (also forms that are sent, before the request leaves the phone) and
 * onPageStarted (whatever got past both is hidden and stopped). The last one happens: a web view asks nobody when a server answers a sent form with "307, send
 * it there instead".
 */
final class WorkspaceWebClient extends WebViewClient {

    private final WorkspaceActivity activity;
    private final String workspace;
    private boolean failed;

    WorkspaceWebClient(WorkspaceActivity activity, String workspace) {
        this.activity = activity;
        this.workspace = workspace;
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) {
        String url = request.getUrl().toString();
        if (!request.isForMainFrame()) return NavigationRules.forFrame(workspace, url) != Where.INSIDE;
        return activity.route(url, request.hasGesture());
    }

    /** Not on the main thread. */
    @Override
    public WebResourceResponse shouldInterceptRequest(WebView web, WebResourceRequest request) {
        boolean inside = NavigationRules.isInside(workspace, request.getUrl().toString());
        String path = request.getUrl().getPath();
        if (inside && path != null && path.startsWith("/api/auth/")) activity.saveSignInSoon();
        if (!request.isForMainFrame() || inside) return null;
        return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null, new ByteArrayInputStream(new byte[0]));
    }

    @Override
    public void onPageStarted(WebView web, String url, Bitmap icon) {
        failed = false;
        activity.pageStarted();
        if (NavigationRules.isInside(workspace, url)) return;
        activity.strayed();
    }

    @Override
    public void onPageFinished(WebView web, String url) {
        activity.pageLoaded(!failed && NavigationRules.isInside(workspace, url));
    }

    @Override
    public void onReceivedError(WebView web, WebResourceRequest request, WebResourceError error) {
        // After a refused certificate comes this one too, which knows less.
        if (!request.isForMainFrame() || failed) return;
        failed = true;
        activity.showProblem(R.string.offline_title, R.string.offline_text);
    }

    @Override
    public void onReceivedSslError(WebView web, SslErrorHandler handler, SslError error) {
        // Always refused in a release build: see the two DevTrust classes. Nothing in this folder can say yes.
        if (DevTrust.tookOver(handler, error, workspace)) return;
        handler.cancel();
        // A picture from elsewhere with a bad certificate is only missing. The page itself is not shown at all.
        if (!NavigationRules.isInside(workspace, error.getUrl())) return;
        failed = true;
        activity.showProblem(R.string.not_secure_title, R.string.not_secure_text);
    }

    /** The page's process ended, for lack of memory for example. Without this the whole app would end. */
    @Override
    public boolean onRenderProcessGone(WebView web, RenderProcessGoneDetail detail) {
        activity.recreate();
        return true;
    }
}
