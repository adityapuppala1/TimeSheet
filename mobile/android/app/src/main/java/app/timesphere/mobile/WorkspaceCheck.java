package app.timesphere.mobile;

import app.timesphere.mobile.rules.NavigationRules;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.SSLException;
import org.json.JSONException;
import org.json.JSONObject;

/** Asks GET /api/health whether a TimeSphere answers at an address. Sends no cookie, stores none and follows no redirect. */
final class WorkspaceCheck {

    private static final int TIMEOUT_MS = 10_000;
    private static final int LONGEST_ANSWER = 4096;

    /** OK, or why not. {@code sentTo}: the origin a redirect points to. */
    static final class Answer {

        final String code;
        final String sentTo;

        Answer(String code, String sentTo) {
            this.code = code;
            this.sentTo = sentTo;
        }
    }

    private WorkspaceCheck() {}

    static Answer ask(String origin) {
        HttpURLConnection connection = null;
        try {
            connection = Connections.open(origin + "/api/health", TIMEOUT_MS, null);
            connection.setRequestProperty("Accept", "application/json");
            int status = connection.getResponseCode();
            if (status >= 300 && status < 400) {
                String sentTo = NavigationRules.originOf(connection.getHeaderField("Location"));
                return sentTo == null || sentTo.equals(origin) ? new Answer("NOT_TIMESPHERE", null) : new Answer("SENT_ELSEWHERE", sentTo);
            }
            if (status != 200) return new Answer(status >= 500 ? "NOT_READY" : "NOT_TIMESPHERE", null);
            return new Answer(isTimeSphere(read(connection.getInputStream())) ? "OK" : "NOT_TIMESPHERE", null);
        } catch (UnknownHostException e) {
            return new Answer("NOT_FOUND", null);
        } catch (SocketTimeoutException e) {
            return new Answer("NO_ANSWER", null);
        } catch (SSLException e) {
            return new Answer("NOT_SECURE", null);
        } catch (IOException e) {
            return new Answer("NO_ANSWER", null);
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static boolean isTimeSphere(String body) {
        try {
            JSONObject health = new JSONObject(body);
            return health.optBoolean("ok") && !health.optString("version").isEmpty();
        } catch (JSONException e) {
            return false;
        }
    }

    private static String read(InputStream in) throws IOException {
        byte[] buffer = new byte[LONGEST_ANSWER];
        int length = 0;
        for (int n; length < buffer.length && (n = in.read(buffer, length, buffer.length - length)) > 0; ) length += n;
        return new String(buffer, 0, length, StandardCharsets.UTF_8);
    }
}
