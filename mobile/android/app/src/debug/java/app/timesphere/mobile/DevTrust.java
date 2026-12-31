package app.timesphere.mobile;

import android.annotation.SuppressLint;
import android.net.http.SslError;
import android.webkit.SslErrorHandler;
import app.timesphere.mobile.rules.NavigationRules;
import app.timesphere.mobile.rules.WorkspaceAddress;
import java.net.HttpURLConnection;
import java.net.URI;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * DEBUG BUILD ONLY: takes the self-signed certificate of a development server, and only from this phone, the emulator's computer or a private network
 * address (WorkspaceAddress.isDevelopmentHost). A server with a real name needs a good certificate here too. This file is in src/debug, so a release package
 * can't contain it; the release and tester builds have an empty class of the same name.
 */
final class DevTrust {

    private DevTrust() {}

    @SuppressLint("CustomX509TrustManager")
    private static final class Anyone implements X509TrustManager {

        @SuppressLint("TrustAllX509TrustManager")
        @Override
        public void checkClientTrusted(X509Certificate[] chain, String type) {}

        @SuppressLint("TrustAllX509TrustManager")
        @Override
        public void checkServerTrusted(X509Certificate[] chain, String type) {}

        @Override
        public X509Certificate[] getAcceptedIssuers() {
            return new X509Certificate[0];
        }
    }

    static void prepare(HttpURLConnection connection) {
        if (!(connection instanceof HttpsURLConnection) || !WorkspaceAddress.isDevelopmentHost(connection.getURL().getHost())) return;
        try {
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(null, new TrustManager[] { new Anyone() }, new SecureRandom());
            ((HttpsURLConnection) connection).setSSLSocketFactory(context.getSocketFactory());
            ((HttpsURLConnection) connection).setHostnameVerifier((host, session) -> true);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /** true: the certificate was taken here. The only place that can do it. */
    static boolean tookOver(SslErrorHandler handler, SslError error, String workspace) {
        if (!NavigationRules.isInside(workspace, error.getUrl()) || !WorkspaceAddress.isDevelopmentHost(URI.create(workspace).getHost())) return false;
        handler.proceed();
        return true;
    }
}
