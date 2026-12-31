package app.timesphere.mobile.rules;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;

import java.nio.charset.StandardCharsets;
import org.junit.Test;

public class KeyMessageTest {

    @Test
    public void isTheLinesTheServerExpects() {
        byte[] message = KeyMessage.of(KeyMessage.SIGN_IN, "https://acme.example.com", "org1", "key1", "abc_-9");
        assertEquals("timesphere-device-key-v1\nsign-in\nhttps://acme.example.com\norg1\nkey1\nabc_-9", new String(message, StandardCharsets.UTF_8));
    }

    @Test
    public void refusesPartsThatCouldMakeAnotherMessage() {
        for (String bad : new String[] { "", "a\nb", "a\rb", "a b", "ä", null, new String(new char[513]).replace('\0', 'a') }) {
            assertFalse(KeyMessage.isLine(bad));
            assertThrows(IllegalArgumentException.class, () -> KeyMessage.of(KeyMessage.ADD, "https://a.example", "org", "key", bad));
        }
        assertThrows(IllegalArgumentException.class, () -> KeyMessage.of("remove", "https://a.example", "org", "key", "abc"));
    }
}
