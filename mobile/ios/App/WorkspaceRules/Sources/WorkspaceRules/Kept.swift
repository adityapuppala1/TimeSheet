import Foundation

/// What the app itself remembers: the workspaces, and what belongs to a sign-in key (with the person's name). In a folder that no backup takes. Earlier versions
/// had it in UserDefaults, which every backup takes: that is moved here once.
public final class Kept {
    /// The one of the app.
    public static let app = Kept(
        folder: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("kept", isDirectory: true),
        before: .standard
    )

    private struct Content: Codable {
        var workspaces: [String] = []
        var keys: [String: Data] = [:]
    }

    private static let oldList = "workspaces"
    private static let oldKey = "sign-in key "

    private let folder: URL
    private let file: URL
    private let before: UserDefaults
    private let lock = NSLock()
    private var content: Content?
    /// Still to be deleted from UserDefaults, as soon as it is written here.
    private var old: [String] = []

    public init(folder: URL, before: UserDefaults) {
        self.folder = folder
        self.before = before
        file = folder.appendingPathComponent("kept.json")
    }

    /// The last one opened first.
    public var workspaces: [String] { lock.withLock { load()?.workspaces ?? [] } }

    public func changeWorkspaces(_ change: (inout [String]) -> Void) { edit { change(&$0.workspaces) } }

    public func key(of origin: String) -> Data? { lock.withLock { load()?.keys[origin] } }

    /// nil: forget it.
    public func setKey(_ key: Data?, of origin: String) { edit { $0.keys[origin] = key } }

    private func edit(_ change: (inout Content) -> Void) {
        lock.withLock {
            guard var now = load() else { return }
            change(&now)
            content = now
            save(now)
        }
    }

    /// nil: it is there and can't be read now. Then nothing is written over it either.
    private func load() -> Content? {
        if let content { return content }
        var found = Content()
        if FileManager.default.fileExists(atPath: file.path) {
            guard let data = try? Data(contentsOf: file) else { return nil }
            found = (try? JSONDecoder().decode(Content.self, from: data)) ?? Content()
        }
        takeOld(&found)
        content = found
        if !old.isEmpty { save(found) }
        return found
    }

    /// What is here already is newer.
    private func takeOld(_ found: inout Content) {
        for (name, value) in before.dictionaryRepresentation() {
            if name == Self.oldList, let list = value as? [String] {
                found.workspaces += list.filter { !found.workspaces.contains($0) }
                old.append(name)
            } else if name.hasPrefix(Self.oldKey), let key = value as? Data {
                let origin = String(name.dropFirst(Self.oldKey.count))
                if found.keys[origin] == nil { found.keys[origin] = key }
                old.append(name)
            }
        }
    }

    private func save(_ now: Content) {
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            // The folder, not the file: the file is a new one after each change and would lose the mark.
            var place = folder
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try place.setResourceValues(values)
            try JSONEncoder().encode(now).write(to: file, options: .atomic)
        } catch {
            // It holds until the app ends, and the old values stay for the next start.
            return
        }
        for name in old { before.removeObject(forKey: name) }
        old = []
    }
}
