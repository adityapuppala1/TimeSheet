import Foundation

/// The workspaces somebody added on this phone, the last one opened first. Addresses only: no name, no sign-in, nothing from inside a workspace.
enum WorkspaceStore {
    private static let key = "workspaces"

    static var all: [String] { UserDefaults.standard.stringArray(forKey: key) ?? [] }

    static func has(_ origin: String) -> Bool { all.contains(origin) }

    /// Adds it, or moves it to the front.
    static func putFirst(_ origin: String) {
        UserDefaults.standard.set([origin] + all.filter { $0 != origin }, forKey: key)
    }

    static func remove(_ origin: String) {
        UserDefaults.standard.set(all.filter { $0 != origin }, forKey: key)
    }
}
