package app.timesphere.mobile;

import android.net.http.SslError;
import android.webkit.SslErrorHandler;
import java.net.HttpURLConnection;

/** The release app has no exception for certificates, and the tester build, which uses this same file, has none either. The debug build has its own copy of this class in src/debug. */
final class DevTrust {

    private DevTrust() {}

    static void prepare(HttpURLConnection connection) {
        // Nothing: the phone's own rules hold.
    }

    /** Never: the caller refuses the certificate. */
    static boolean tookOver(SslErrorHandler handler, SslError error, String workspace) {
        return false;
    }
}
