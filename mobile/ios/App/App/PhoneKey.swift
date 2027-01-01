import Foundation
import LocalAuthentication
import Security
import UIKit
import WorkspaceRules

/// Signing in with Face ID or Touch ID, the twin of PhoneKey.java. The Secure Enclave holds a key for each person of a workspace; it signs once after a check, and is worth
/// nothing after somebody adds another finger or face. No password is kept, and the app never sees a finger or a face.
///
/// The page of the workspace asks (timesphereKey, apps/web/src/lib/phone-key.ts). A page can make the question appear, never answer it. What is signed is put
/// together here (KeyMessage). The phone does not say whose finger or face it was: each opens every key here. So the
/// question names the account (iOS shows these words for Touch ID; for Face ID the card on the page is the only hint). No backup takes the key or what belongs to it (Kept).
final class PhoneKey {
    typealias Reply = ([String: Any]) -> Void

    /// What a workspace has here. `fingers`: which fingers and faces the phone knew when the key was made.
    private struct Entry: Codable {
        let keyId: String
        let workspaceId: String
        let name: String
        let fingers: Data?
        /// What else tells the account from another, and the workspace's id for the person. Not there in a key from before 2027.
        var detail: String?
        var person: String?

        /// Two keys from before `person` was kept have only the name to go by. One with and one without: nobody knows, so both stay.
        func samePerson(_ other: Entry) -> Bool {
            let one = person ?? "", another = other.person ?? ""
            return one.isEmpty && another.isEmpty ? name == other.name : one == another
        }

        var account: String { [name, detail ?? ""].filter { !$0.isEmpty }.joined(separator: ", ") }

        var forPage: [String: Any] { ["keyId": keyId, "workspaceId": workspaceId, "name": name, "detail": detail ?? "", "person": person ?? ""] }
    }

    private struct Refused: Error { let why: String }

    private static let queue = DispatchQueue(label: "app.timesphere.key")
    /// The head of an X.509 public key on the curve P-256. The Secure Enclave gives only the point that follows it.
    private static let head = Data([0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00])

    private let workspace: String
    private var asking: LAContext?
    /// Made and signed with, but the server has not taken it yet.
    private var new: Entry?
    /// The key that signed on this page just now.
    private var signedKey: String?
    /// Questions to sign in that the person closed, one after another. A page that goes on asking has to wait.
    private var closed = 0
    private var askAgainAt: TimeInterval = 0
    private static let closedMost = 2
    /// People of one workspace on this phone.
    private static let most = 5
    private static let pause: TimeInterval = 30

    init(origin: String) { workspace = origin }

    /// On the main thread, one message of the page.
    func take(_ message: [String: Any], reply: @escaping Reply) {
        switch message["kind"] as? String {
        case "state": state(reply)
        case "add": add(message, reply)
        case "keep": keep(message["keyId"] as? String, reply)
        case "sign": sign(wanted(message), message["challenge"] as? String, reply)
        case "describe": describe(message, reply)
        case "forget":
            Self.forget(workspace, wanted(message))
            reply(["ok": true])
        default: Self.no("unknown", reply)
        }
    }

    // MARK: What the page may ask

    private func state(_ reply: Reply) {
        var error: NSError?
        let can = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        let none = error?.code == LAError.biometryNotEnrolled.rawValue || error?.code == LAError.passcodeNotSet.rawValue
        let keys = Self.entries(workspace).map(\.forPage)
        // `key` alone is what a workspace from before "keys" reads.
        reply(["ok": true, "available": can ? "yes" : none ? "none-enrolled" : "no", "keys": keys, "key": keys.first.map { $0 as Any } ?? NSNull()])
    }

    /// The key a message is about. Without a name (a workspace from before "keys"): the last one used.
    private func wanted(_ message: [String: Any]) -> String {
        message["keyId"] as? String ?? Self.entries(workspace).first?.keyId ?? ""
    }

    /// One line without hidden characters: people choose their own names, and the phone's question must not read as another account's.
    private static func text(_ message: [String: Any], _ part: String) -> String {
        let hidden = CharacterSet.controlCharacters.union(.whitespacesAndNewlines).union(.illegalCharacters)
        let words = (message[part] as? String ?? "").components(separatedBy: hidden).filter { !$0.isEmpty }
        return String(words.joined(separator: " ").prefix(200))
    }

    /// Gives a key from before 2027 its address and its person, once, right after it signed. Nothing that is there is ever changed: a script in the page could
    /// otherwise put one person's name on another's key.
    private func describe(_ message: [String: Any], _ reply: Reply) {
        var entries = Self.entries(workspace)
        let keyId = message["keyId"] as? String
        for i in entries.indices where keyId != nil && keyId == signedKey && entries[i].keyId == keyId && (entries[i].person ?? "").isEmpty {
            entries[i].detail = Self.text(message, "detail")
            entries[i].person = Self.text(message, "person")
        }
        signedKey = nil
        Self.save(workspace, entries)
        reply(["ok": true])
    }

    private func add(_ message: [String: Any], _ reply: @escaping Reply) {
        guard asking == nil else { return Self.no("busy", reply) }
        dropNew()
        guard let keyId = message["keyId"] as? String, let workspaceId = message["workspaceId"] as? String, let challenge = message["challenge"] as? String,
              let bytes = KeyMessage.of(.add, origin: workspace, workspaceId: workspaceId, keyId: keyId, challenge: challenge) else { return Self.no("failed", reply) }
        let entry = Entry(keyId: keyId, workspaceId: workspaceId, name: Self.text(message, "name"), fingers: Self.fingers(), detail: Self.text(message, "detail"), person: Self.text(message, "person"))
        guard Self.entries(workspace).filter({ !$0.samePerson(entry) }).count < Self.most else { return Self.no("full", reply) }
        guard let made = Self.make(Self.tag(workspace, keyId)) else { return Self.no("failed", reply) }
        new = entry
        ask(keyId, bytes, "Use Face ID or Touch ID to sign in to your workspace as \(entry.account)", reply) { signature in
            ["ok": true, "signature": signature, "publicKey": made, "device": UIDevice.current.model]
        }
    }

    /// The server took the new key: it comes first from now on, and the one this person had before goes.
    private func keep(_ keyId: String?, _ reply: Reply) {
        guard let entry = new, entry.keyId == keyId else { return Self.no("unknown", reply) }
        let before = Self.entries(workspace)
        Self.save(workspace, [entry] + before.filter { !$0.samePerson(entry) })
        for gone in before where gone.samePerson(entry) && gone.keyId != entry.keyId { Self.delete(Self.tag(workspace, gone.keyId)) }
        new = nil
        reply(["ok": true])
    }

    private func sign(_ keyId: String, _ challenge: String?, _ reply: @escaping Reply) {
        guard asking == nil else { return Self.no("busy", reply) }
        guard ProcessInfo.processInfo.systemUptime >= askAgainAt else { return Self.no("wait", reply) }
        guard let entry = Self.entries(workspace).first(where: { $0.keyId == keyId }), entry.fingers == Self.fingers() || Self.fingers() == nil else {
            Self.forget(workspace, keyId)
            return Self.no("gone", reply)
        }
        guard let challenge, let bytes = KeyMessage.of(.signIn, origin: workspace, workspaceId: entry.workspaceId, keyId: entry.keyId, challenge: challenge) else { return Self.no("failed", reply) }
        let account = entry.account
        let place = URL(string: workspace)?.host ?? "your workspace"
        ask(entry.keyId, bytes, account.isEmpty ? "Sign in to \(place)" : "Sign in to \(place) as \(account)", reply) { [weak self, workspace] signature in
            // The last one used stands first in the list.
            let entries = Self.entries(workspace)
            Self.save(workspace, entries.filter { $0.keyId == keyId } + entries.filter { $0.keyId != keyId })
            self?.signedKey = keyId
            return ["ok": true, "signature": signature]
        }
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
                    if why == "gone" { Self.forget(self.workspace, keyId) }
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
        signedKey = nil
        open?.invalidate()
        dropNew()
    }

    private func dropNew() {
        guard let gone = new else { return }
        new = nil
        Self.delete(Self.tag(workspace, gone.keyId))
    }

    /// The workspace leaves this phone, and every key of it.
    static func forget(_ origin: String) {
        let gone = entries(origin)
        Kept.app.setKey(nil, of: origin)
        for entry in gone { delete(tag(origin, entry.keyId)) }
    }

    /// One key, because the server does not take it any more or the person does not want it here.
    private static func forget(_ origin: String, _ keyId: String) {
        let kept = entries(origin)
        guard kept.contains(where: { $0.keyId == keyId }) else { return }
        save(origin, kept.filter { $0.keyId != keyId })
        delete(tag(origin, keyId))
    }

    private static func delete(_ tag: Data) { SecItemDelete([kSecClass: kSecClassKey, kSecAttrApplicationTag: tag] as [CFString: Any] as CFDictionary) }

    /// Changes when a finger or a face is added or removed. nil: the phone does not say now, and the key itself decides.
    private static func fingers() -> Data? {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return nil }
        return context.evaluatedPolicyDomainState
    }

    /// The last one used first. Before 2027 a workspace had one key, kept without the list.
    private static func entries(_ origin: String) -> [Entry] {
        guard let data = Kept.app.key(of: origin) else { return [] }
        if let many = try? JSONDecoder().decode([Entry].self, from: data) { return many }
        return (try? JSONDecoder().decode(Entry.self, from: data)).map { [$0] } ?? []
    }

    private static func save(_ origin: String, _ entries: [Entry]) {
        Kept.app.setKey(entries.isEmpty ? nil : try? JSONEncoder().encode(entries), of: origin)
    }

    private static func tag(_ origin: String, _ keyId: String) -> Data { Data("sign-in \(origin) \(keyId)".utf8) }
    private static func no(_ why: String, _ reply: Reply) { reply(["ok": false, "why": why]) }
}
