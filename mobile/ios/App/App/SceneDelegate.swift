import Capacitor
import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    private static let change = "app.timesphere.mobile.CHOOSE"
    var window: UIWindow?
    private let start = StartViewController()
    /// The start picture, over everything while the app is in the background.
    private let cover = UIImageView(image: UIImage(named: "Splash"))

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

    /// The list of open apps shows a picture of each: payslips and sign-in pages are nobody else's business. iOS takes it after this returns. Not when the app only
    /// stops being active: Face ID, a permission question and the control centre do that too, over a page somebody is still using.
    func sceneDidEnterBackground(_ scene: UIScene) {
        guard let window else { return }
        cover.contentMode = .scaleAspectFill
        cover.clipsToBounds = true
        cover.frame = window.bounds
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        window.addSubview(cover)
    }

    func sceneWillEnterForeground(_ scene: UIScene) { cover.removeFromSuperview() }

    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem) async -> Bool {
        guard shortcutItem.type == Self.change else { return false }
        start.showList()
        return true
    }
}
