package app.timesphere.mobile;

import android.annotation.TargetApi;
import android.content.Context;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.net.Uri;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyInfo;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import app.timesphere.mobile.rules.KeyMessage;
import app.timesphere.mobile.rules.NavigationRules;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Signing in with a finger or a face. The phone holds a key for each person of a workspace in its secure hardware; Android lets it sign once after a strong check, and
 * destroys it when somebody adds another finger or face. No password is kept, and the app never sees a finger or a face.
 *
 * The page of the workspace asks (TimeSphereKey, apps/web/src/lib/phone-key.ts), the web view gives this to that one origin only. A page can make the
 * question appear, never answer it. What is signed is put together here (KeyMessage).
 *
 * The phone knows its fingers and faces, not whose they are: each of them opens every key here. The question therefore names the account.
 */
final class PhoneKey {

    private static final String NAME = "TimeSphereKey";
    private static final String STORE = "AndroidKeyStore";
    private static final int LARGEST_MESSAGE = 4096;
    /** People of one workspace on this phone. */
    private static final int MOST = 5;
    private static final int TEXT_MOST = 200;
    private static final int CLOSED_MOST = 2;
    private static final long PAUSE_MS = 30_000;

    private final WorkspaceActivity activity;
    private final String workspace;
    private CancellationSignal asking;
    /** Made and signed with, but the server has not taken it yet. */
    private String newKey;
    private JSONObject newEntry;
    /** The key that signed on this page just now. */
    private String signedKey;
    /** Questions to sign in that the person closed, one after another. A page that goes on asking has to wait. */
    private int closed;
    private long askAgainAt;

    PhoneKey(WorkspaceActivity activity, String workspace) {
        this.activity = activity;
        this.workspace = workspace;
    }

    void listen(WebView web) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(web, NAME, Collections.singleton(workspace), (view, message, origin, mainFrame, reply) -> {
            if (!mainFrame || !workspace.equals(NavigationRules.originOf(origin.toString()))) return;
            if (message.getType() != WebMessageCompat.TYPE_STRING) return;
            String text = message.getData();
            if (text == null || text.length() > LARGEST_MESSAGE) return;
            try {
                take(new JSONObject(text), reply);
            } catch (JSONException | StackOverflowError e) {
                // Not a message of the web app: nobody waits for an answer.
            }
        });
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private void take(JSONObject message, JavaScriptReplyProxy reply) throws JSONException {
        Answer answer = new Answer(message.optInt("id"), reply);
        try {
            switch (message.optString("kind")) {
                case "state":
                    state(answer);
                    break;
                case "add":
                    add(message, answer);
                    break;
                case "keep":
                    keep(message.optString("keyId"), answer);
                    break;
                case "sign":
                    sign(wanted(message), message.optString("challenge"), answer);
                    break;
                case "describe":
                    describe(message, answer);
                    break;
                case "forget":
                    forget(activity, workspace, wanted(message));
                    answer.ok(new JSONObject());
                    break;
                default:
                    answer.no("unknown");
            }
        } catch (GeneralSecurityException | IOException | RuntimeException e) {
            Log.w(NAME, "failed", e);
            dropNew();
            answer.no("failed");
        }
    }

    /* ---------- What the page may ask ---------- */

    @TargetApi(Build.VERSION_CODES.Q)
    private void state(Answer answer) throws JSONException {
        List<JSONObject> entries = entries(activity, workspace);
        // `key` alone is what a workspace from before "keys" reads.
        answer.ok(new JSONObject().put("available", available()).put("keys", new JSONArray(entries)).put("key", entries.isEmpty() ? JSONObject.NULL : entries.get(0)));
    }

    /** The key a message is about. Without a name (a workspace from before "keys"): the last one used. */
    private String wanted(JSONObject message) {
        List<JSONObject> entries = entries(activity, workspace);
        return message.optString("keyId", entries.isEmpty() ? "" : entries.get(0).optString("keyId"));
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private String available() {
        BiometricManager manager = activity.getSystemService(BiometricManager.class);
        int can;
        if (manager == null) can = BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE;
        else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) can = manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        else can = manager.canAuthenticate();
        if (can == BiometricManager.BIOMETRIC_SUCCESS) return "yes";
        return can == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ? "none-enrolled" : "no";
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private void add(JSONObject message, Answer answer) throws GeneralSecurityException, IOException, JSONException {
        if (asking != null) {
            answer.no("busy");
            return;
        }
        dropNew();
        String keyId = message.optString("keyId");
        String org = message.optString("workspaceId");
        byte[] bytes = KeyMessage.of(KeyMessage.ADD, workspace, org, keyId, message.optString("challenge"));
        JSONObject entry = about(new JSONObject().put("keyId", keyId).put("workspaceId", org), message);
        List<JSONObject> others = entries(activity, workspace);
        others.removeIf(other -> samePerson(other, entry));
        if (others.size() >= MOST) {
            answer.no("full");
            return;
        }
        newEntry = entry;
        newKey = alias(workspace, keyId);
        KeyPair pair = make(newKey);
        ask(pair.getPrivate(), bytes, R.string.key_add_title, entry, answer, signature ->
            new JSONObject().put("signature", signature).put("publicKey", encode(pair.getPublic().getEncoded())).put("device", device())
        );
    }

    /** What a person reads to know the account: {name, detail}. `person` is the workspace's id for them. */
    private static JSONObject about(JSONObject entry, JSONObject message) throws JSONException {
        for (String part : new String[] { "name", "detail", "person" }) {
            entry.put(part, line(message, part));
        }
        return entry;
    }

    /** One line without hidden characters: people choose their own names, and the phone's question must not read as another account's. */
    private static String line(JSONObject message, String part) {
        String text = message.optString(part).replaceAll("[\\p{C}\\p{Z}]+", " ").trim();
        return text.substring(0, Math.min(text.length(), TEXT_MOST));
    }

    /** Two keys from before `person` was kept have only the name to go by. One with and one without: nobody knows, so both stay. */
    private static boolean samePerson(JSONObject one, JSONObject other) {
        String a = one.optString("person");
        String b = other.optString("person");
        return a.isEmpty() && b.isEmpty() ? one.optString("name").equals(other.optString("name")) : a.equals(b);
    }

    /**
     * Gives a key from before 2027 its address and its person, once, right after it signed. Nothing that is there is ever changed: a script in the page could
     * otherwise put one person's name on another's key.
     */
    private void describe(JSONObject message, Answer answer) throws JSONException {
        String keyId = message.optString("keyId");
        List<JSONObject> entries = entries(activity, workspace);
        for (JSONObject entry : entries) {
            if (!keyId.equals(signedKey) || !keyId.equals(entry.optString("keyId")) || !entry.optString("person").isEmpty()) continue;
            entry.put("detail", line(message, "detail")).put("person", line(message, "person"));
        }
        signedKey = null;
        save(activity, workspace, entries);
        answer.ok(new JSONObject());
    }

    /** The server took the new key: it comes first from now on, and the one this person had before goes. */
    private void keep(String keyId, Answer answer) throws GeneralSecurityException, IOException, JSONException {
        if (newEntry == null || !keyId.equals(newEntry.getString("keyId"))) {
            answer.no("unknown");
            return;
        }
        List<JSONObject> after = new ArrayList<>(Collections.singletonList(newEntry));
        List<String> gone = new ArrayList<>();
        for (JSONObject before : entries(activity, workspace)) {
            if (samePerson(before, newEntry)) gone.add(before.optString("keyId"));
            else after.add(before);
        }
        save(activity, workspace, after);
        newKey = null;
        newEntry = null;
        for (String before : gone) if (!before.equals(keyId)) delete(alias(workspace, before));
        answer.ok(new JSONObject());
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private void sign(String keyId, String challenge, Answer answer) throws GeneralSecurityException, IOException, JSONException {
        if (asking != null) {
            answer.no("busy");
            return;
        }
        if (SystemClock.elapsedRealtime() < askAgainAt) {
            answer.no("wait");
            return;
        }
        JSONObject entry = entry(keyId);
        PrivateKey key = entry == null ? null : (PrivateKey) keys().getKey(alias(workspace, keyId), null);
        if (key == null) {
            forget(activity, workspace, keyId);
            answer.no("gone");
            return;
        }
        byte[] bytes = KeyMessage.of(KeyMessage.SIGN_IN, workspace, entry.getString("workspaceId"), keyId, challenge);
        try {
            ask(key, bytes, R.string.key_sign_title, entry, answer, signature -> {
                putFirst(keyId);
                signedKey = keyId;
                return new JSONObject().put("signature", signature);
            });
        } catch (KeyPermanentlyInvalidatedException e) {
            // Another finger or face was added to the phone.
            forget(activity, workspace, keyId);
            answer.no("gone");
        }
    }

    private JSONObject entry(String keyId) {
        for (JSONObject entry : entries(activity, workspace)) if (entry.optString("keyId").equals(keyId)) return entry;
        return null;
    }

    /** The last one used stands first in the list. */
    private void putFirst(String keyId) {
        List<JSONObject> entries = entries(activity, workspace);
        List<JSONObject> first = new ArrayList<>();
        entries.removeIf(entry -> entry.optString("keyId").equals(keyId) && first.add(entry));
        first.addAll(entries);
        save(activity, workspace, first);
    }

    /* ---------- The key ---------- */

    @TargetApi(Build.VERSION_CODES.Q)
    private static KeyPair make(String alias) throws GeneralSecurityException {
        KeyGenParameterSpec.Builder how = new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            // One signature for each check, and never after another finger or face was added.
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
            .setUnlockedDeviceRequired(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) how.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
        KeyPairGenerator maker = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE);
        maker.initialize(how.build());
        KeyPair pair = maker.generateKeyPair();
        // An emulator has no such hardware. Only the debug build of a developer goes on without.
        if (!BuildConfig.DEBUG && !inHardware(pair.getPrivate())) throw new GeneralSecurityException("not in hardware");
        return pair;
    }

    /** Some phones keep keys in software and say nothing about it. Such a key could be copied, so it is none for signing in. */
    @TargetApi(Build.VERSION_CODES.Q)
    @SuppressWarnings("deprecation")
    private static boolean inHardware(PrivateKey key) throws GeneralSecurityException {
        KeyInfo info = KeyFactory.getInstance(key.getAlgorithm(), STORE).getKeySpec(key, KeyInfo.class);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return info.isInsideSecureHardware();
        int level = info.getSecurityLevel();
        return level != KeyProperties.SECURITY_LEVEL_SOFTWARE && level != KeyProperties.SECURITY_LEVEL_UNKNOWN;
    }

    private interface Result {
        JSONObject with(String signature) throws JSONException;
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private void ask(PrivateKey key, byte[] bytes, int title, JSONObject whose, Answer answer, Result result) throws GeneralSecurityException {
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(key);
        CancellationSignal now = new CancellationSignal();
        BiometricPrompt.Builder prompt = new BiometricPrompt.Builder(activity)
            .setTitle(activity.getString(title))
            .setSubtitle(Uri.parse(workspace).getAuthority())
            .setNegativeButton(activity.getString(R.string.cancel), activity.getMainExecutor(), (dialog, which) -> refused(now, answer, "cancelled"));
        String account = whose.optString("detail").isEmpty() ? whose.optString("name") : whose.optString("name") + "\n" + whose.optString("detail");
        if (!account.isEmpty()) prompt.setDescription(account);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) prompt.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        BiometricPrompt.AuthenticationCallback done = new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult checked) {
                if (asking != now) return;
                asking = null;
                closed = 0;
                try {
                    Signature ready = checked.getCryptoObject().getSignature();
                    ready.update(bytes);
                    answer.ok(result.with(encode(ready.sign())));
                } catch (GeneralSecurityException | JSONException | RuntimeException e) {
                    dropNew();
                    answer.no("failed");
                }
            }

            @Override
            public void onAuthenticationError(int code, CharSequence text) {
                refused(now, answer, reason(code));
            }
        };
        asking = now;
        try {
            prompt.build().authenticate(new BiometricPrompt.CryptoObject(signer), now, activity.getMainExecutor(), done);
        } catch (RuntimeException e) {
            // No question is open, so the next one is not "busy".
            asking = null;
            throw e;
        }
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private static String reason(int code) {
        switch (code) {
            case BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT:
            case BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT:
                return "locked";
            case BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED:
            case BiometricPrompt.BIOMETRIC_ERROR_CANCELED:
            case BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT:
                return "cancelled";
            default:
                return "failed";
        }
    }

    private void refused(CancellationSignal which, Answer answer, String why) {
        if (asking != which) return;
        asking = null;
        if (why.equals("cancelled") && newKey == null) countClosed();
        dropNew();
        answer.no(why);
    }

    private void countClosed() {
        closed += 1;
        if (closed < CLOSED_MOST) return;
        closed = 0;
        askAgainAt = SystemClock.elapsedRealtime() + PAUSE_MS;
    }

    /** Another page begins, or the screen goes: nobody waits for the answer any more. */
    void closeQuestion() {
        CancellationSignal open = asking;
        asking = null;
        signedKey = null;
        if (open != null) open.cancel();
        dropNew();
    }

    private void dropNew() {
        String alias = newKey;
        newKey = null;
        newEntry = null;
        if (alias != null) delete(alias);
    }

    /** The workspace leaves this phone, and every key of it. */
    static void forget(Context context, String origin) {
        List<JSONObject> entries = entries(context, origin);
        list(context).edit().remove(origin).apply();
        for (JSONObject entry : entries) delete(alias(origin, entry.optString("keyId")));
    }

    /** One key, because the server does not take it any more or the person does not want it here. */
    private static void forget(Context context, String origin, String keyId) {
        List<JSONObject> entries = entries(context, origin);
        if (!entries.removeIf(entry -> entry.optString("keyId").equals(keyId))) return;
        save(context, origin, entries);
        delete(alias(origin, keyId));
    }

    private static void delete(String alias) {
        try {
            keys().deleteEntry(alias);
        } catch (GeneralSecurityException | IOException e) {
            // It stays in the phone, where nothing knows its name any more.
        }
    }

    private static KeyStore keys() throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance(STORE);
        store.load(null);
        return store;
    }

    private static String alias(String origin, String keyId) {
        return "sign-in " + origin + " " + keyId;
    }

    /** For each workspace a list of {keyId, workspaceId, name, detail, person}, the last one used first. */
    private static SharedPreferences list(Context context) {
        return context.getSharedPreferences("keys", Context.MODE_PRIVATE);
    }

    private static List<JSONObject> entries(Context context, String origin) {
        String text = list(context).getString(origin, "[]");
        List<JSONObject> entries = new ArrayList<>();
        try {
            // Before 2027 a workspace had one key, kept without the list.
            JSONArray kept = text.startsWith("[") ? new JSONArray(text) : new JSONArray().put(new JSONObject(text));
            for (int i = 0; i < kept.length(); i++) entries.add(kept.getJSONObject(i));
        } catch (JSONException broken) {
            entries.clear();
        }
        return entries;
    }

    private static void save(Context context, String origin, List<JSONObject> entries) {
        list(context).edit().putString(origin, new JSONArray(entries).toString()).apply();
    }

    private static String device() {
        String maker = Build.MANUFACTURER;
        return Build.MODEL.toLowerCase().startsWith(maker.toLowerCase()) ? Build.MODEL : maker + " " + Build.MODEL;
    }

    private static String encode(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.NO_WRAP);
    }

    private final class Answer {

        private final int id;
        private final JavaScriptReplyProxy reply;

        Answer(int id, JavaScriptReplyProxy reply) {
            this.id = id;
            this.reply = reply;
        }

        void ok(JSONObject with) throws JSONException {
            send(with.put("ok", true));
        }

        void no(String why) {
            try {
                send(new JSONObject().put("ok", false).put("why", why));
            } catch (JSONException e) {
                throw new IllegalStateException(e);
            }
        }

        private void send(JSONObject with) throws JSONException {
            if (!activity.isDestroyed()) reply.postMessage(with.put("id", id).toString());
        }
    }
}
