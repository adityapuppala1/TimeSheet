import Capacitor
import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    private static let change = "app.timesphere.mobile.CHOOSE"
    var window: UIWindow?
    private let start = StartViewController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = start
        window?.makeKeyAndVisible()
        UIApplication.shared.shortcutItems = [
            UIApplicationShortcutItem(type: Self.change, localizedTitle: "Change workspace", localizedSubtitle: nil, icon: UIApplicationShortcutIcon(systemImageName: "building.2"))
        ]
        if connectionOptions.shortcutItem?.type == Self.change { start.showList() }
    }

    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem) async -> Bool {
        guard shortcutItem.type == Self.change else { return false }
        start.showList()
        return true
    }
}
