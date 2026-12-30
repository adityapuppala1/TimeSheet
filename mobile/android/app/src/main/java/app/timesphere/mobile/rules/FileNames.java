package app.timesphere.mobile.rules;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Names of downloaded files. They come from a page or a server, so they are never used as a path. */
public final class FileNames {

    /** In bytes. A phone's storage takes 255. */
    private static final int LONGEST = 180;
    private static final int LONGEST_ENDING = 12;
    /** More than that of a name is not looked at. */
    private static final int ENOUGH = 1000;
    private static final Pattern EXTENDED = Pattern.compile("filename\\*\\s*=\\s*UTF-8'[^']*'([^;\\s]+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern QUOTED = Pattern.compile("filename\\s*=\\s*\"([^\"]*)\"", Pattern.CASE_INSENSITIVE);
    private static final Pattern BARE = Pattern.compile("filename\\s*=\\s*([^;\"\\s]+)", Pattern.CASE_INSENSITIVE);

    private FileNames() {}

    /** The last part only, without control and direction characters (which can hide the real ending) and without what a phone's storage refuses. */
    public static String safe(String name) {
        String last = name == null ? "" : name.substring(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
        if (last.length() > ENOUGH) last = last.substring(0, ENOUGH / 2) + last.substring(last.length() - ENOUGH / 2);
        String clean = last.replaceAll("[\\p{Cc}\\p{Cf}]", "").replaceAll("[:*?\"<>|]", "_").replaceAll("^[.\\s]+", "").trim();
        if (clean.isEmpty()) return "file";
        if (bytes(clean) <= LONGEST) return clean;
        int dot = clean.lastIndexOf('.');
        String ending = dot > 0 && clean.length() - dot <= LONGEST_ENDING ? clean.substring(dot) : "";
        int end = clean.length() - ending.length();
        // By whole characters: an emoji is two of Java's.
        while (end > 0 && bytes(clean.substring(0, end)) + bytes(ending) > LONGEST) end = clean.offsetByCodePoints(end, -1);
        return clean.substring(0, end) + ending;
    }

    private static int bytes(String text) {
        return text.getBytes(StandardCharsets.UTF_8).length;
    }

    /** The name in a Content-Disposition header, else the last part of the address. */
    public static String fromHeader(String header, String url) {
        String text = header == null ? "" : header;
        Matcher extended = EXTENDED.matcher(text);
        if (extended.find()) return safe(decode(extended.group(1)));
        Matcher quoted = QUOTED.matcher(text);
        if (quoted.find()) return safe(quoted.group(1));
        Matcher bare = BARE.matcher(text);
        if (bare.find()) return safe(bare.group(1));
        return safe(decode(url.split("[?#]", 2)[0]));
    }

    /** Percent-encoding as UTF-8. What is not encoded properly stays as it is. */
    private static String decode(String text) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] in = text.getBytes(StandardCharsets.UTF_8);
        for (int i = 0; i < in.length; i++) {
            int high = i + 2 < in.length && in[i] == '%' ? Character.digit(in[i + 1], 16) : -1;
            int low = high >= 0 ? Character.digit(in[i + 2], 16) : -1;
            if (low < 0) out.write(in[i]);
            else {
                out.write(high * 16 + low);
                i += 2;
            }
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }
}
