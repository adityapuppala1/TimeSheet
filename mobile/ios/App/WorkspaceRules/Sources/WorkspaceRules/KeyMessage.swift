import Foundation

/// What a phone key signs, the twin of KeyMessage.java. The server puts the same lines together and refuses everything else. The origin is the one the app
/// opened, never one the page names, so a signature made for one workspace is worth nothing at another.
public enum KeyMessage {
    public enum Purpose: String {
        case add = "add"
        case signIn = "sign-in"
    }

    /// nil: a part is missing, too long, or holds a sign that could make another message.
    public static func of(_ purpose: Purpose, origin: String, workspaceId: String, keyId: String, challenge: String) -> Data? {
        let parts = [origin, workspaceId, keyId, challenge]
        guard parts.allSatisfy(isLine) else { return nil }
        return Data((["timesphere-device-key-v1", purpose.rawValue] + parts).joined(separator: "\n").utf8)
    }

    static func isLine(_ text: String) -> Bool {
        !text.isEmpty && text.utf8.count <= 512 && text.utf8.allSatisfy { $0 > 0x20 && $0 <= 0x7E }
    }
}
