package app.timesphere.mobile.rules;

import java.nio.charset.StandardCharsets;

/**
 * What a phone key signs. The server puts the same lines together (apps/api, device keys) and refuses everything else. The origin is the one the app opened,
 * never one the page names, so a signature made for one workspace is worth nothing at another.
 */
public final class KeyMessage {

    public static final String ADD = "add";
    public static final String SIGN_IN = "sign-in";
    private static final String FIRST = "timesphere-device-key-v1";
    private static final int LONGEST = 512;

    private KeyMessage() {}

    public static byte[] of(String purpose, String origin, String workspaceId, String keyId, String challenge) {
        if (!purpose.equals(ADD) && !purpose.equals(SIGN_IN)) throw new IllegalArgumentException("purpose");
        String[] lines = { FIRST, purpose, origin, workspaceId, keyId, challenge };
        for (String line : lines) if (!isLine(line)) throw new IllegalArgumentException("line");
        return String.join("\n", lines).getBytes(StandardCharsets.UTF_8);
    }

    /** One line of plain signs: a break in it could make two lines, and so another message. */
    public static boolean isLine(String text) {
        if (text == null || text.isEmpty() || text.length() > LONGEST) return false;
        for (int i = 0; i < text.length(); i++) if (text.charAt(i) <= ' ' || text.charAt(i) > '~') return false;
        return true;
    }
}
