package app.timesphere.mobile.rules;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * What somebody typed as the address of a workspace, made into an origin such as {@code https://hr.example.com}, or refused.
 *
 * Plain Java without Android classes, so that the unit tests run it as it is. The iPhone app has the same rules in Swift; both are tested with
 * mobile/rules/cases.json.
 *
 * Strict on purpose. The result decides where passwords go and which pages may use the camera, so anything that two programs could read in two ways is
 * refused: a name before an @, a backslash, spaces, numbers that a browser turns into an IP address, and letters that only look like others.
 */
public final class WorkspaceAddress {

    public enum Problem {
        EMPTY,
        /** http://. The app opens it only in a debug build, and only from a development host. */
        NOT_HTTPS,
        /** Letters outside a-z. The browser shows such an address as "xn--..." when it is copied, and that one works. */
        NOT_PLAIN,
        INVALID
    }

    public static final class Refused extends Exception {

        public final Problem problem;

        Refused(Problem problem) {
            super(problem.name());
            this.problem = problem;
        }
    }

    private static final int LONGEST = 2048;
    private static final Pattern SCHEME = Pattern.compile("^([a-zA-Z][a-zA-Z0-9+.-]*)://(.*)$");
    private static final Pattern HOST_AND_PORT = Pattern.compile("^([a-z0-9.-]+?)\\.?(?::([0-9]{1,8}))?$");
    private static final Pattern LABEL = Pattern.compile("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$");
    private static final Pattern NUMBER = Pattern.compile("^(?:[0-9]+|0x[0-9a-f]*)$");
    private static final Pattern IPV4_PART = Pattern.compile("^(?:0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])$");

    private WorkspaceAddress() {}

    /** @param allowHttp true in a debug build only, and even there it holds for development hosts alone */
    public static String toOrigin(String typed, boolean allowHttp) throws Refused {
        String text = typed == null ? "" : typed.trim();
        if (text.isEmpty()) throw new Refused(Problem.EMPTY);
        if (text.length() > LONGEST) throw new Refused(Problem.INVALID);

        String scheme = "https";
        Matcher withScheme = SCHEME.matcher(text);
        if (withScheme.matches()) {
            scheme = withScheme.group(1).toLowerCase(Locale.ROOT);
            text = withScheme.group(2);
        }
        boolean http = scheme.equals("http");
        if (!http && !scheme.equals("https")) throw new Refused(Problem.INVALID);

        String authority = text.split("[/?#]", 2)[0];
        for (int i = 0; i < authority.length(); i++) if (authority.charAt(i) > 127) throw new Refused(Problem.NOT_PLAIN);
        Matcher parts = HOST_AND_PORT.matcher(authority.toLowerCase(Locale.ROOT));
        if (!parts.matches()) throw new Refused(Problem.INVALID);
        String host = parts.group(1);
        if (!isHost(host)) throw new Refused(Problem.INVALID);

        int usual = http ? 80 : 443;
        int port = parts.group(2) == null ? usual : Integer.parseInt(parts.group(2));
        if (port < 1 || port > 65535) throw new Refused(Problem.INVALID);
        if (http && !(allowHttp && isDevelopmentHost(host))) throw new Refused(Problem.NOT_HTTPS);
        return scheme + "://" + host + (port == usual ? "" : ":" + port);
    }

    /**
     * A server on somebody's own desk: this phone, the computer that runs the emulator, or an address of a private network (RFC 1918). Only for these does a
     * debug build take plain http and a certificate the phone does not trust. Everything with a real name needs a good certificate in every build.
     */
    public static boolean isDevelopmentHost(String host) {
        if (host == null) return false;
        if (host.equalsIgnoreCase("localhost") || host.equals("127.0.0.1")) return true;
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return false;
        for (String part : parts) if (!IPV4_PART.matcher(part).matches()) return false;
        int second = Integer.parseInt(parts[1]);
        return parts[0].equals("10") || (parts[0].equals("192") && second == 168) || (parts[0].equals("172") && second >= 16 && second <= 31);
    }

    private static boolean isHost(String host) {
        if (host.length() > 253) return false;
        String[] labels = host.split("\\.", -1);
        for (String label : labels) if (!LABEL.matcher(label).matches()) return false;
        // A browser reads a host whose last part is a number as an IP address: "192.168.1" becomes 192.168.0.1. Only the full form is taken.
        if (!NUMBER.matcher(labels[labels.length - 1]).matches()) return true;
        if (labels.length != 4) return false;
        for (String label : labels) if (!IPV4_PART.matcher(label).matches()) return false;
        return true;
    }
}
