import Foundation

/// Where a workspace's files wait in the app's own temporary folder, and how long. The same as Android's FileShelf.java: change them together.
///
/// downloads/<random>/name: waits for the person's decision. Gone as soon as there is one.
/// downloads/open/<random>.keep: a mark, nothing more: the folder of that name was given to another app, which may read it later, so it stays for an hour.
public final class FileShelf {
    /// The largest file a workspace takes itself has 50 MB.
    public static let largest: Int64 = 200 * 1024 * 1024
    public static let lentFor: TimeInterval = 60 * 60
    public static let lentAtMost = 10
    public static let aMinuteAtMost = 10

    /// The one of the app.
    public static let app = FileShelf(cache: FileManager.default.temporaryDirectory)

    private let cache: URL
    private let waiting: URL
    private let marks: URL
    private let clock: () -> Date
    private let files = FileManager.default
    private var taken: [Date] = []

    public init(cache: URL, clock: @escaping () -> Date = Date.init) {
        self.cache = cache
        self.clock = clock
        waiting = cache.appendingPathComponent("downloads", isDirectory: true)
        marks = waiting.appendingPathComponent("open", isDirectory: true)
    }

    /// How large a new file may be: never more than half of what is free, so that the phone keeps working.
    public static func room(free: Int64) -> Int64 { min(largest, max(0, free) / 2) }

    public var room: Int64 {
        let free = (try? cache.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage
        return Self.room(free: free ?? 0)
    }

    /// A page can ask again and again.
    public func mayTakeAnother() -> Bool {
        let now = clock()
        taken.removeAll { abs(now.timeIntervalSince($0)) >= 60 }
        if taken.count >= Self.aMinuteAtMost { return false }
        taken.append(now)
        return true
    }

    /// A place for a new file. Each has its own folder, so two with the same name are no problem.
    public func empty(_ name: String) throws -> URL {
        dropOldLent()
        let folder = waiting.appendingPathComponent(UUID().uuidString, isDirectory: true)
        #if os(iOS)
        try files.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        #else
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        #endif
        return folder.appendingPathComponent(name)
    }

    /// Another app got it. It stays where it is, because that app has its address already.
    public func lend(_ file: URL) {
        guard let id = idOf(file) else { return }
        try? files.createDirectory(at: marks, withIntermediateDirectories: true)
        let mark = marks.appendingPathComponent(id + ".keep")
        guard files.createFile(atPath: mark.path, contents: nil, attributes: [.modificationDate: clock()]) else { return forget(file) }
        for old in lent().dropLast(Self.lentAtMost) { drop(old.id) }
    }

    /// The person decided: not wanted.
    public func forget(_ file: URL?) {
        if let id = file.flatMap(idOf) { drop(id) }
    }

    /// At a fresh start: everything except what another app may still be reading.
    public func tidy() {
        dropOldLent()
        let kept = Set(lent().map(\.id))
        for one in names(in: waiting) where one != "open" && !kept.contains(one) { try? files.removeItem(at: waiting.appendingPathComponent(one)) }
    }

    /// A workspace was removed. The web view keeps photos it took for an upload in this folder too, so all of it goes.
    public func clear() {
        for one in names(in: cache) { try? files.removeItem(at: cache.appendingPathComponent(one)) }
    }

    /// Only a file directly in a folder of ours. A wrong path is never a reason to delete something else.
    private func idOf(_ file: URL) -> String? {
        let folder = file.deletingLastPathComponent()
        let id = folder.lastPathComponent
        return UUID(uuidString: id) != nil && folder.deletingLastPathComponent().standardizedFileURL.path == waiting.standardizedFileURL.path ? id : nil
    }

    private func drop(_ id: String) {
        try? files.removeItem(at: waiting.appendingPathComponent(id, isDirectory: true))
        try? files.removeItem(at: marks.appendingPathComponent(id + ".keep"))
    }

    private func dropOldLent() {
        // Both ways: somebody may set the phone's clock back.
        for one in lent() where abs(clock().timeIntervalSince(one.since)) >= Self.lentFor { drop(one.id) }
    }

    /// The oldest first.
    private func lent() -> [(id: String, since: Date)] {
        names(in: marks).filter { $0.hasSuffix(".keep") }.map { name in
            let since = (try? files.attributesOfItem(atPath: marks.appendingPathComponent(name).path))?[.modificationDate] as? Date
            return (String(name.dropLast(5)), since ?? .distantPast)
        }.sorted { $0.since < $1.since }
    }

    private func names(in folder: URL) -> [String] { (try? files.contentsOfDirectory(atPath: folder.path)) ?? [] }
}
