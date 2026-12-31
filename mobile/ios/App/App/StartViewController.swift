import Capacitor
import UIKit
import WebKit

/// The start page (mobile/www), in Capacitor's web view. It opens the last workspace by itself.
final class StartViewController: CAPBridgeViewController {
    private var started = false

    /// Not Capacitor's own: that one watches the cookies of all workspaces, which share this store, and copies them to a second place that "Remove" would miss.
    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        WKWebViewConfiguration()
    }

    /// The clock stands on the dark head of the page.
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(WorkspacePlugin())
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        bridge?.triggerWindowJSEvent(eventName: "timesphere:shown")
        if started { return }
        started = true
        if let last = WorkspaceStore.all.first { open(last, animated: false) }
    }

    func open(_ origin: String, animated: Bool = true) {
        guard presentedViewController == nil, WorkspaceStore.has(origin) else { return }
        WorkspaceStore.putFirst(origin)
        let workspace = WorkspaceViewController(origin: origin)
        workspace.modalPresentationStyle = .fullScreen
        present(workspace, animated: animated)
    }

    /// The quick action "Change workspace" on the app's icon.
    func showList() {
        started = true
        dismiss(animated: false)
    }
}
