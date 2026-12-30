package app.timesphere.mobile;

import java.io.IOException;
import java.net.CookieHandler;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * The app's own requests, beside those of the web view. Java gives every connection the process's one CookieHandler, if a library has set one, and that
 * decides then what is sent and where the answer's cookies go, for all workspaces together. This app has no use for it, so it is taken away before each
 * connection is made: a connection sends the cookies it was given here, and stores none.
 */
final class Connections {

    private Connections() {}

    /** @param cookies the Cookie header, or null for none */
    static HttpURLConnection open(String url, int timeoutMs, String cookies) throws IOException {
        CookieHandler.setDefault(null);
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        DevTrust.prepare(connection);
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(timeoutMs);
        connection.setReadTimeout(timeoutMs);
        connection.setUseCaches(false);
        if (cookies != null) connection.setRequestProperty("Cookie", cookies);
        return connection;
    }
}
