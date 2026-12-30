package app.timesphere.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.CookieHandler;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** A library may set a CookieHandler for the whole process, as Capacitor's cookie plugin does. The app's own requests must not care. */
public class CookiesTest {

    private boolean stored;
    private ServerSocket server;
    private String origin;
    private CompletableFuture<String> request;

    @Before
    public void before() throws IOException {
        CookieHandler.setDefault(new CookieHandler() {
            @Override
            public Map<String, List<String>> get(URI uri, Map<String, List<String>> headers) {
                return Map.of("Cookie", List.of("other=workspace"));
            }

            @Override
            public void put(URI uri, Map<String, List<String>> headers) {
                stored = true;
            }
        });
        server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
        origin = "http://127.0.0.1:" + server.getLocalPort();
        request = CompletableFuture.supplyAsync(this::answerOnce);
    }

    @After
    public void after() throws IOException {
        CookieHandler.setDefault(null);
        server.close();
    }

    private String answerOnce() {
        try (Socket socket = server.accept()) {
            BufferedReader in = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder head = new StringBuilder();
            for (String line; (line = in.readLine()) != null && !line.isEmpty(); ) head.append(line).append('\n');
            String body = "{\"ok\":true,\"version\":\"9.0.1\"}";
            socket.getOutputStream().write(("HTTP/1.1 200 OK\r\nSet-Cookie: planted=1; domain=b.example\r\nConnection: close\r\nContent-Length: " + body.length() + "\r\n\r\n" + body).getBytes(StandardCharsets.UTF_8));
            return head.toString();
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    public void theHealthCheckSendsAndStoresNone() throws Exception {
        assertEquals("OK", WorkspaceCheck.ask(origin).code);
        assertFalse(request.get(5, TimeUnit.SECONDS).toLowerCase().contains("cookie"));
        assertFalse(stored);
    }

    @Test
    public void aDownloadSendsOnlyItsOwnAndStoresNone() throws Exception {
        HttpURLConnection connection = Connections.open(origin + "/file", 5000, "own=1");
        assertEquals(200, connection.getResponseCode());
        String sent = request.get(5, TimeUnit.SECONDS);
        assertTrue(sent, sent.contains("Cookie: own=1\n"));
        assertFalse(sent, sent.contains("other"));
        assertFalse(stored);
    }
}
