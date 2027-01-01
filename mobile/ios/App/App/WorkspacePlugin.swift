import Capacitor
import WebKit
import WorkspaceRules

/// What the bundled start page may ask for. Only that page has it: it runs in StartViewController's web view, which never opens another address. The
/// workspaces run in WorkspaceViewController, which has no Capacitor bridge at all.
final class WorkspacePlugin: CAPInstancePlugin, CAPBridgedPlugin {
    let identifier = "WorkspacePlugin"
    let jsName = "Workspace"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "add", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]

    @objc func list(_ call: CAPPluginCall) {
        #if DEBUG
        let debug = true
        #else
        let debug = false
        #endif
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? ""
        call.resolve(["workspaces": WorkspaceStore.all, "debug": debug, "version": version, "build": build])
    }

    /// Checks an address and remembers it. Answers {origin} or rejects with a code the page turns into words.
    @objc func add(_ call: CAPPluginCall) {
        let origin: String
        do {
            origin = try WorkspaceAddress.toOrigin(call.getString("address") ?? "")
        } catch {
            let code = (error as? WorkspaceAddress.Problem)?.rawValue ?? "INVALID"
            call.reject(code, code)
            return
        }
        Task {
            switch await WorkspaceCheck(origin: origin).ask() {
            case .fine:
                WorkspaceStore.putFirst(origin)
                call.resolve(["origin": origin])
            case let .refused(code, sentTo):
                call.reject(code, code, nil, ["origin": origin, "sentTo": sentTo ?? ""])
            }
        }
    }

    @objc func open(_ call: CAPPluginCall) {
        guard let origin = call.getString("origin"), WorkspaceStore.has(origin) else {
            call.reject("INVALID", "INVALID")
            return
        }
        DispatchQueue.main.async {
            (self.bridge?.viewController as? StartViewController)?.open(origin)
            call.resolve()
        }
    }

    /// Forgets the address, all files that wait here, and what the web view keeps of it, the sign-in included. Whether a workspace may use the camera or the
    /// location is kept by the web view itself, not by the app.
    @objc func remove(_ call: CAPPluginCall) {
        guard let origin = call.getString("origin"), WorkspaceStore.has(origin), let host = URL(string: origin)?.host else {
            call.reject("INVALID", "INVALID")
            return
        }
        WorkspaceStore.remove(origin)
        PhoneKey.forget(origin)
        // Of all workspaces: a file does not say where it is from, and none is waiting for a decision while this page is on the screen.
        FileShelf.app.clear()
        DispatchQueue.main.async {
            let store = WKWebsiteDataStore.default()
            let kinds = WKWebsiteDataStore.allWebsiteDataTypes()
            store.fetchDataRecords(ofTypes: kinds) { records in
                // WebKit names the records by site, "example.com" for hr.example.com.
                let own = records.filter { host == $0.displayName || host.hasSuffix("." + $0.displayName) }
                store.removeData(ofTypes: kinds, for: own) { call.resolve() }
            }
        }
    }
}
