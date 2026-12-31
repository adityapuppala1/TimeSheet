import Foundation
import LocalAuthentication
import Security
import UIKit
import WorkspaceRules

/// Signing in with Face ID or Touch ID, the twin of PhoneKey.java. The Secure Enclave holds a key for each workspace; it signs once after a check, and is worth
/// nothing after somebody adds another finger or face. No password is kept, and the app never sees a finger or a face.
///
/// The page of the workspace asks (timesphereKey, apps/web/src/lib/phone-key.ts). A page can make the question appear, never answer it. What is signed is put
/// together here (KeyMessage).
final class PhoneKey {
    typealias Reply = ([String: Any]) -> Void

    /// What a workspace has here. `fingers`: which fingers and faces the phone knew when the key was made.
    private struct Entry: Codable {
        let keyId: String
        let workspaceId: String
        let name: String
        let fingers: Data?
    }

    private struct Refused: Error { let why: String }

    private static let queue = DispatchQueue(label: "app.timesphere.key")
    /// The head of an X.509 public key on the curve P-256. The Secure Enclave gives only the point that follows it.
    private static let head = Data([0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00])

    private let workspace: String
    private var asking: LAContext?
    /// Made and signed with, but the server has not taken it yet.
    private var new: Entry?
    /// Questions to sign in that the person closed, one after another. A page that goes on asking has to wait.
    private var closed = 0
    private var askAgainAt: TimeInterval = 0
    private static let closedMost = 2
    private static let pause: TimeInterval = 30

    init(origin: String) { workspace = origin }

    /// On the main thread, one message of the page.
    func take(_ message: [String: Any], reply: @escaping Reply) {
        switch message["kind"] as? String {
        case "state": state(reply)
        case "add": add(message, reply)
        case "keep": keep(message["keyId"] as? String, reply)
        case "sign": sign(message["challenge"] as? String, reply)
        case "forget":
            Self.forget(workspace)
            reply(["ok": true])
        default: Self.no("unknown", reply)
        }
    }

    // MARK: What the page may ask

    private func state(_ reply: Reply) {
        var error: NSError?
        let can = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        let none = error?.code == LAError.biometryNotEnrolled.rawValue || error?.code == LAError.passcodeNotSet.rawValue
        var key: Any = NSNull()
        if let entry = Self.entry(workspace) { key = ["keyId": entry.keyId, "workspaceId": entry.workspaceId, "name": entry.name] }
        reply(["ok": true, "available": can ? "yes" : none ? "none-enrolled" : "no", "key": key])
    }

    private func add(_ message: [String: Any], _ reply: @escaping Reply) {
        guard asking == nil else { return Self.no("busy", reply) }
        dropNew()
        guard let keyId = message["keyId"] as? String, let workspaceId = message["workspaceId"] as? String, let challenge = message["challenge"] as? String,
              let bytes = KeyMessage.of(.add, origin: workspace, workspaceId: workspaceId, keyId: keyId, challenge: challenge),
              let made = Self.make(Self.tag(workspace, keyId)) else { return Self.no("failed", reply) }
        new = Entry(keyId: keyId, workspaceId: workspaceId, name: String((message["name"] as? String ?? "").prefix(200)), fingers: Self.fingers())
        ask(keyId, bytes, "Use Face ID or Touch ID to sign in to your workspace", reply) { signature in
            ["ok": true, "signature": signature, "publicKey": made, "device": UIDevice.current.model]
        }
    }

    /// The server took the new key: it is the one of this workspace from now on, and the one before goes.
    private func keep(_ keyId: String?, _ reply: Reply) {
        guard let entry = new, entry.keyId == keyId, let data = try? JSONEncoder().encode(entry) else { return Self.no("unknown", reply) }
        let before = Self.entry(workspace)
        UserDefaults.standard.set(data, forKey: Self.place(workspace))
        if let before, before.keyId != entry.keyId { Self.delete(Self.tag(workspace, before.keyId)) }
        new = nil
        reply(["ok": true])
    }

    private func sign(_ challenge: String?, _ reply: @escaping Reply) {
        guard asking == nil else { return Self.no("busy", reply) }
        guard ProcessInfo.processInfo.systemUptime >= askAgainAt else { return Self.no("wait", reply) }
        guard let entry = Self.entry(workspace), entry.fingers == Self.fingers() || Self.fingers() == nil else {
            Self.forget(workspace)
            return Self.no("gone", reply)
        }
        guard let challenge, let bytes = KeyMessage.of(.signIn, origin: workspace, workspaceId: entry.workspaceId, keyId: entry.keyId, challenge: challenge) else { return Self.no("failed", reply) }
        ask(entry.keyId, bytes, "Sign in to \(URL(string: workspace)?.host ?? "your workspace")", reply) { ["ok": true, "signature": $0] }
    }

    // MARK: The key

    /// Makes a key and answers its public half, X.509 in base64.
    private static func make(_ tag: Data) -> String? {
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], nil) else { return nil }
        let how: [CFString: Any] = [
            kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits: 256,
            kSecAttrTokenID: kSecAttrTokenIDSecureEnclave,
            kSecPrivateKeyAttrs: [kSecAttrIsPermanent: true, kSecAttrApplicationTag: tag, kSecAttrAccessControl: access] as [CFString: Any]
        ]
        guard let key = SecKeyCreateRandomKey(how as CFDictionary, nil), let open = SecKeyCopyPublicKey(key), let point = SecKeyCopyExternalRepresentation(open, nil) as Data? else { return nil }
        return (head + point).base64EncodedString()
    }

    private func ask(_ keyId: String, _ bytes: Data, _ reason: String, _ reply: @escaping Reply, _ result: @escaping (String) -> [String: Any]) {
        let context = LAContext()
        context.localizedReason = reason
        // The password is typed on the page.
        context.localizedFallbackTitle = ""
        asking = context
        let tag = Self.tag(workspace, keyId)
        // Signing waits for the person.
        Self.queue.async {
            let done = Result { try Self.signature(tag, bytes, context) }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.asking === context else { return Self.no("cancelled", reply) }
                self.asking = nil
                switch done {
                case .success(let signature):
                    self.closed = 0
                    reply(result(signature))
                case .failure(let error):
                    let why = (error as? Refused)?.why ?? "failed"
                    if why == "cancelled", self.new == nil { self.countClosed() }
                    self.dropNew()
                    if why == "gone" { Self.forget(self.workspace) }
                    Self.no(why, reply)
                }
            }
        }
    }

    private static func signature(_ tag: Data, _ bytes: Data, _ context: LAContext) throws -> String {
        var found: CFTypeRef?
        let which: [CFString: Any] = [kSecClass: kSecClassKey, kSecAttrApplicationTag: tag, kSecReturnRef: true, kSecUseAuthenticationContext: context]
        guard SecItemCopyMatching(which as CFDictionary, &found) == errSecSuccess, let found else { throw Refused(why: "gone") }
        var problem: Unmanaged<CFError>?
        guard let signature = SecKeyCreateSignature(found as! SecKey, .ecdsaSignatureMessageX962SHA256, bytes as CFData, &problem) as Data? else {
            throw Refused(why: reason(problem?.takeRetainedValue()))
        }
        return signature.base64EncodedString()
    }

    private static func reason(_ error: CFError?) -> String {
        guard let error = error as Error? as NSError? else { return "failed" }
        if error.domain == NSOSStatusErrorDomain { return error.code == Int(errSecUserCanceled) ? "cancelled" : "failed" }
        switch LAError.Code(rawValue: error.code) {
        case .userCancel, .systemCancel, .appCancel, .userFallback: return "cancelled"
        case .biometryLockout: return "locked"
        default: return "failed"
        }
    }

    private func countClosed() {
        closed += 1
        guard closed >= Self.closedMost else { return }
        closed = 0
        askAgainAt = ProcessInfo.processInfo.systemUptime + Self.pause
    }

    /// Another page begins, or the screen goes: nobody waits for the answer any more.
    func closeQuestion() {
        let open = asking
        asking = nil
        open?.invalidate()
        dropNew()
    }

    private func dropNew() {
        guard let gone = new else { return }
        new = nil
        Self.delete(Self.tag(workspace, gone.keyId))
    }

    /// The key of a workspace that leaves this phone, or that the server does not take any more.
    static func forget(_ origin: String) {
        guard let entry = Self.entry(origin) else { return }
        UserDefaults.standard.removeObject(forKey: place(origin))
        delete(tag(origin, entry.keyId))
    }

    private static func delete(_ tag: Data) { SecItemDelete([kSecClass: kSecClassKey, kSecAttrApplicationTag: tag] as [CFString: Any] as CFDictionary) }

    /// Changes when a finger or a face is added or removed. nil: the phone does not say now, and the key itself decides.
    private static func fingers() -> Data? {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return nil }
        return context.evaluatedPolicyDomainState
    }

    private static func entry(_ origin: String) -> Entry? {
        UserDefaults.standard.data(forKey: place(origin)).flatMap { try? JSONDecoder().decode(Entry.self, from: $0) }
    }

    private static func place(_ origin: String) -> String { "sign-in key " + origin }
    private static func tag(_ origin: String, _ keyId: String) -> Data { Data("sign-in \(origin) \(keyId)".utf8) }
    private static func no(_ why: String, _ reply: Reply) { reply(["ok": false, "why": why]) }
}
