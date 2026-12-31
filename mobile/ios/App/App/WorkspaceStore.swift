import WorkspaceRules

/// The workspaces somebody added on this phone, the last one opened first. Addresses only: no name, no sign-in, nothing from inside a workspace.
/// No backup takes them (Kept).
enum WorkspaceStore {
    static var all: [String] { Kept.app.workspaces }

    static func has(_ origin: String) -> Bool { all.contains(origin) }

    /// Adds it, or moves it to the front.
    static func putFirst(_ origin: String) {
        Kept.app.changeWorkspaces { $0 = [origin] + $0.filter { $0 != origin } }
    }

    static func remove(_ origin: String) {
        Kept.app.changeWorkspaces { $0.removeAll { $0 == origin } }
    }
}
