package app.timesphere.mobile.rules;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Where an address may open, seen from the workspace that is on the screen. Plain Java, tested with mobile/rules/cases.json like the iPhone app's.
 *
 * The addresses come from the web view, which has already written them in their one normal form. What is not in that form is blocked, not repaired.
 */
public final class NavigationRules {

    public enum Where {
        /** The workspace's own origin (or, in a frame, something the workspace's own content policy decides about). */
        INSIDE,
        /** Another website: the phone's browser. */
        BROWSER,
        /** Mail or phone: the app the person uses for it. */
        APP,
        /** Single sign-on, which can't work in a web view. */
        SIGN_ON,
        /** The app's own list of workspaces: a link in the web app's sign-in page. */
        WORKSPACES,
        BLOCKED
    }

    /** The web app links to it. It carries nothing, and it is not known to the phone, so no other app or website can use it. */
    public static final String WORKSPACES_LINK = "timesphere-app://workspaces";

    /** Where the button of the widget leads. */
    public static final String PUNCH_PATH = "/app/attendance";

    private static final Pattern WEB = Pattern.compile("^(https?)://([a-z0-9._-]+|\\[[0-9a-f:.]+])(?::([0-9]{1,5}))?(?=[/?#]|$)", Pattern.CASE_INSENSITIVE);
    private static final Pattern SIGN_ON = Pattern.compile("^/api/auth/sso/[^/?#]+/start/?(?:[?#].*)?$", Pattern.CASE_INSENSITIVE);

    private NavigationRules() {}

    /** Scheme, host and port, without the usual port. null: not a plain web address. */
    public static String originOf(String url) {
        if (url == null) return null;
        Matcher web = WEB.matcher(url);
        if (!web.find()) return null;
        String scheme = web.group(1).toLowerCase(Locale.ROOT);
        String port = web.group(3);
        boolean usual = port == null || Integer.parseInt(port) == (scheme.equals("https") ? 443 : 80);
        return scheme + "://" + web.group(2).toLowerCase(Locale.ROOT) + (usual ? "" : ":" + Integer.parseInt(port));
    }

    public static boolean isInside(String workspace, String url) {
        return workspace.equals(originOf(url));
    }

    /** The page itself. */
    public static Where forPage(String workspace, String url) {
        if (url == null) return Where.BLOCKED;
        if (url.equals(WORKSPACES_LINK)) return Where.WORKSPACES;
        String origin = originOf(url);
        if (origin == null) return url.startsWith("mailto:") || url.startsWith("tel:") ? Where.APP : Where.BLOCKED;
        if (!origin.equals(workspace)) return Where.BROWSER;
        return isSignOn(url) ? Where.SIGN_ON : Where.INSIDE;
    }

    /**
     * A frame in the page. Which https sites may be framed is said by the workspace's own content policy (course packages come from their own origin).
     * No frame gets anything from the app, and none may start another app.
     */
    public static Where forFrame(String workspace, String url) {
        if (url == null) return Where.BLOCKED;
        if (url.startsWith("blob:") || url.startsWith("data:") || url.equals("about:blank") || url.equals("about:srcdoc")) return Where.INSIDE;
        String origin = originOf(url);
        if (origin == null) return Where.BLOCKED;
        if (origin.equals(workspace)) return isSignOn(url) ? Where.BLOCKED : Where.INSIDE;
        return origin.startsWith("https://") ? Where.INSIDE : Where.BLOCKED;
    }

    private static boolean isSignOn(String url) {
        Matcher web = WEB.matcher(url);
        return web.find() && SIGN_ON.matcher(url.substring(web.end())).matches();
    }
}
