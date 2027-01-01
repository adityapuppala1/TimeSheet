import UIKit
import WebKit
import WorkspaceRules

/// One workspace: its own web app, at its own address, in a plain web view.
///
/// SECURITY. This web view is not Capacitor's: no plugin and no bridge exists here. A page can reach two things, from the main page
/// of this one origin only: timesphereFiles takes files, timesphereKey (PhoneKey) signs in after a finger or a face. The page can't leave the origin and gets the camera only after the person's yes.
final class WorkspaceViewController: UIViewController {
    private let workspace: String
    private var web: WKWebView!
    private let problem = UIStackView()
    private let problemTitle = UILabel()
    private let problemText = UILabel()
    private var incoming: (file: URL, handle: FileHandle, size: Int, got: Int)?
    /// One file at a time: from the moment a download starts, or a page has given a file, until the person has decided about it.
    private var busy = false
    private var download: (task: WKDownload, file: URL, watch: NSKeyValueObservation)?
    private var strayedAt: Date?
    /// The last tap on the page, in seconds since the phone started. A page can make a click up, but not this.
    private var tappedAt = -TimeInterval.infinity
    private var leaveAgainAt: TimeInterval = 0
    /// How long a tap counts, as in a browser.
    private static let tapHolds: TimeInterval = 5
    /// After "Cancel" a page may not ask again at once to open something outside the app.
    private static let pause: TimeInterval = 30
    private lazy var key = PhoneKey(origin: workspace)

    init(origin: String) {
        workspace = origin
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("made in code only") }

    private var home: URL { URL(string: workspace + "/app")! }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        // The browser's name for the app. The web app looks for it, to leave out what can't work here.
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "0"
        configuration.applicationNameForUserAgent = "TimeSphereApp/\(version) (\(build))"
        if let file = Bundle.main.url(forResource: "files", withExtension: "js"), let script = try? String(contentsOf: file, encoding: .utf8) {
            configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            configuration.userContentController.addScriptMessageHandler(FileMessages(owner: self), contentWorld: .page, name: "timesphereFiles")
        }

        configuration.userContentController.addScriptMessageHandler(KeyMessages(owner: self), contentWorld: .page, name: "timesphereKey")

        web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.isOpaque = false
        web.backgroundColor = .systemBackground
        // Only looks on: the page gets every touch as before.
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        tap.cancelsTouchesInView = false
        tap.delaysTouchesEnded = false
        tap.delegate = self
        web.addGestureRecognizer(tap)
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        setUpProblem()
        // Clear of the notch and the bars. The keyboard is the web view's own business.
        let free = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: free.topAnchor),
            web.leadingAnchor.constraint(equalTo: free.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: free.trailingAnchor),
            web.bottomAnchor.constraint(equalTo: free.bottomAnchor),
            problem.centerYAnchor.constraint(equalTo: free.centerYAnchor),
            problem.leadingAnchor.constraint(equalTo: free.leadingAnchor, constant: 24),
            problem.trailingAnchor.constraint(equalTo: free.trailingAnchor, constant: -24)
        ])
        web.load(URLRequest(url: home))
    }

    /// Back to the list: what was still on its way is not wanted any more.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        guard isBeingDismissed else { return }
        key.closeQuestion()
        drop()
        guard let gone = download else { return }
        download = nil
        gone.task.cancel { _ in }
        FileShelf.app.forget(gone.file)
    }

    // MARK: Where to go

    /// true: the web view may open it. Otherwise it was dealt with here.
    private func route(_ url: URL) -> Bool {
        switch NavigationRules.forPage(workspace, url.absoluteString) {
        case .inside: return true
        case .browser, .app: leave(url)
        case .signOn: explainSignOn()
        case .workspaces: dismiss(animated: true)
        case .blocked: break
        }
        return false
    }

    @objc private func tapped() { tappedAt = ProcessInfo.processInfo.systemUptime }

    /// The browser, the mail app or the phone. After a tap they open at once. A page that wants it by itself gets a question on the screen: usually nobody asked for
    /// it, but the tap can also be too long ago when the server took its time (the way to a payment page), or be one of VoiceOver or a keyboard, which is not
    /// seen here. Not WebKit's .linkActivated: a script that clicks a link gets that too.
    private func leave(_ url: URL) {
        let now = ProcessInfo.processInfo.systemUptime
        if now - tappedAt < Self.tapHolds {
            UIApplication.shared.open(url)
            return
        }
        guard now >= leaveAgainAt, presentedViewController == nil else { return }
        let to = NavigationRules.originOf(url.absoluteString) ?? String(url.absoluteString.prefix(100))
        let alert = UIAlertController(title: "This page wants to open something outside the app", message: to, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Open", style: .default) { _ in UIApplication.shared.open(url) })
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in self?.leaveAgainAt = ProcessInfo.processInfo.systemUptime + Self.pause })
        present(alert, animated: true)
    }

    private func explainSignOn() {
        let alert = UIAlertController(title: "Single sign-on is not in the app yet",
                                      message: "Sign in here with your email and password, or use single sign-on in your phone's browser.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Open the browser", style: .default) { [workspace] _ in UIApplication.shared.open(URL(string: workspace + "/login")!) })
        alert.addAction(UIAlertAction(title: "Close", style: .cancel))
        present(alert, animated: true)
    }

    // MARK: When loading fails

    private func setUpProblem() {
        problemTitle.font = .preferredFont(forTextStyle: .title2)
        problemTitle.accessibilityTraits = .header
        problemText.font = .preferredFont(forTextStyle: .body)
        problemText.textColor = .secondaryLabel
        for label in [problemTitle, problemText] {
            label.numberOfLines = 0
            label.textAlignment = .center
            label.adjustsFontForContentSizeCategory = true
        }
        var filled = UIButton.Configuration.filled()
        filled.title = "Try again"
        let again = UIButton(configuration: filled, primaryAction: UIAction { [weak self] _ in self?.tryAgain() })
        var plain = UIButton.Configuration.plain()
        plain.title = "Change workspace"
        let change = UIButton(configuration: plain, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        problem.axis = .vertical
        problem.spacing = 12
        problem.isHidden = true
        problem.translatesAutoresizingMaskIntoConstraints = false
        for part in [problemTitle, problemText, again, change] { problem.addArrangedSubview(part) }
        view.addSubview(problem)
    }

    private func show(_ error: Error) {
        let code = (error as NSError).code
        // Stopped by the rules above or turned into a download: the page is still there.
        if code == NSURLErrorCancelled || code == 102 { return }
        let host = home.host ?? workspace
        let refused = [NSURLErrorSecureConnectionFailed, NSURLErrorServerCertificateUntrusted, NSURLErrorServerCertificateHasBadDate,
                       NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorServerCertificateNotYetValid].contains(code)
        problemTitle.text = refused ? "The connection to \(host) is not secure" : "Can't reach \(host)"
        problemText.text = refused
            ? "Your phone does not trust the certificate of this address, so the app did not open it. Tell your administrator."
            : "Check your connection, then try again. If other websites work, your workspace may be down for a moment."
        problem.isHidden = false
        web.isHidden = true
        UIAccessibility.post(notification: .screenChanged, argument: problemTitle)
    }

    /// A page of another site began in here, whatever the way. Nothing of it is shown.
    private func strayed() {
        web.isHidden = true
        web.stopLoading()
        let again = strayedAt.map { Date().timeIntervalSince($0) < 15 } ?? false
        strayedAt = Date()
        if !again {
            web.load(URLRequest(url: home))
            return
        }
        problemTitle.text = "\(home.host ?? workspace) leads to another website"
        problemText.text = "The app opens only pages of your workspace, so it stopped. Tell your administrator."
        problem.isHidden = false
        UIAccessibility.post(notification: .screenChanged, argument: problemTitle)
    }

    private func tryAgain() {
        if NavigationRules.isInside(workspace, web.url?.absoluteString) { web.reload() } else { web.load(URLRequest(url: home)) }
    }

    // MARK: Files

    /// The phone's own sheet: look at it, save it to Files, or give it to another app.
    private func offer(_ file: URL) {
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.completionWithItemsHandler = { [weak self] _, completed, _, _ in
            // Closed without a choice: deleted. Given to another app: that one may still be reading, so it stays for an hour.
            if completed { FileShelf.app.lend(file) } else { FileShelf.app.forget(file) }
            self?.busy = false
        }
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        present(sheet, animated: true)
    }

    private func sayFailed(_ reason: String = "Try again.") {
        // Not over a question that is already there, and not again and again.
        guard presentedViewController == nil else { return }
        let alert = UIAlertController(title: "The file could not be downloaded", message: reason, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Close", style: .cancel))
        present(alert, animated: true)
    }

    private func drop() {
        guard let gone = incoming else { return }
        incoming = nil
        try? gone.handle.close()
        FileShelf.app.forget(gone.file)
    }

    private static let oneAtATime = "One file at a time. Finish with the first one, then download the next."
    private static let tooMany = "Too many files at once. Wait a minute, then try again."
    private static let tooLarge = "This file is too large for the app, or for the free space on your phone."

    /// nil: a new file may come. Otherwise why not.
    private func whyNot(size: Int64) -> String? {
        if busy { return Self.oneAtATime }
        if !FileShelf.app.mayTakeAnother() { return Self.tooMany }
        return size > FileShelf.app.room ? Self.tooLarge : nil
    }

    /// One message of native/files.js. true: go on.
    fileprivate func take(_ message: [String: Any]) -> Bool {
        do {
            switch message["kind"] as? String {
            case "begin":
                drop()
                guard let size = message["size"] as? Int, size >= 0 else { return false }
                if let reason = whyNot(size: Int64(size)) {
                    sayFailed(reason)
                    return false
                }
                let file = try FileShelf.app.empty(FileNames.safe(message["name"] as? String))
                guard FileManager.default.createFile(atPath: file.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete]) else { return false }
                incoming = (file, try FileHandle(forWritingTo: file), size, 0)
            case "part":
                guard var now = incoming, let text = message["data"] as? String, text.count <= 1024 * 1024, let data = Data(base64Encoded: text), now.got + data.count <= now.size else {
                    drop()
                    return false
                }
                try now.handle.write(contentsOf: data)
                now.got += data.count
                incoming = now
            case "end":
                guard let done = incoming, done.got == done.size, !busy else {
                    drop()
                    return false
                }
                try done.handle.close()
                incoming = nil
                busy = true
                offer(done.file)
            default:
                drop()
            }
            return true
        } catch {
            drop()
            sayFailed()
            return false
        }
    }

    fileprivate func takeKey(_ message: [String: Any], reply: @escaping PhoneKey.Reply) { key.take(message, reply: reply) }

    private var isInside: Bool { NavigationRules.isInside(workspace, web.url?.absoluteString) }

    fileprivate func isOwnPage(_ frame: WKFrameInfo) -> Bool {
        frame.isMainFrame && isOwn(frame.securityOrigin)
    }

    private func isOwn(_ origin: WKSecurityOrigin) -> Bool {
        let port = origin.port == 0 ? "" : ":\(origin.port)"
        return NavigationRules.isInside(workspace, "\(origin.protocol)://\(origin.host)\(port)")
    }
}

/// Holds its owner weakly: the web view keeps a message handler for as long as it lives.
private final class FileMessages: NSObject, WKScriptMessageHandlerWithReply {
    weak var owner: WorkspaceViewController?
    init(owner: WorkspaceViewController) { self.owner = owner }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let owner, owner.isOwnPage(message.frameInfo), let body = message.body as? [String: Any] else {
            replyHandler("no", nil)
            return
        }
        replyHandler(owner.take(body) ? "ok" : "no", nil)
    }
}

private final class KeyMessages: NSObject, WKScriptMessageHandlerWithReply {
    weak var owner: WorkspaceViewController?
    init(owner: WorkspaceViewController) { self.owner = owner }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let owner, owner.isOwnPage(message.frameInfo), let body = message.body as? [String: Any] else {
            replyHandler(["ok": false, "why": "unknown"], nil)
            return
        }
        owner.takeKey(body) { replyHandler($0, nil) }
    }
}

extension WorkspaceViewController: UIGestureRecognizerDelegate {
    /// Beside the web view's own.
    func gestureRecognizer(_ one: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}

extension WorkspaceViewController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        // No frame yet: a new window. createWebViewWith below decides.
        guard let frame = action.targetFrame else { return decisionHandler(.allow) }
        if !frame.isMainFrame { return decisionHandler(NavigationRules.forFrame(workspace, url.absoluteString) == .inside ? .allow : .cancel) }
        if action.shouldPerformDownload { return decisionHandler(NavigationRules.isInside(workspace, url.absoluteString) ? .download : .cancel) }
        decisionHandler(route(url) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard response.isForMainFrame else { return decisionHandler(.allow) }
        guard NavigationRules.isInside(workspace, response.response.url?.absoluteString) else { return decisionHandler(.cancel) }
        let header = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        decisionHandler(!response.canShowMIMEType || header.lowercased().hasPrefix("attachment") ? .download : .allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        key.closeQuestion()
        guard isInside else { return strayed() }
        problem.isHidden = true
        web.isHidden = false
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { show(error) }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    #if DEBUG
    /// DEBUG BUILD ONLY: the self-signed certificate of a development server on this phone or in a private network. A server with a real name needs a good
    /// certificate here too. Not compiled into a release.
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.host == home.host, WorkspaceAddress.isDevelopmentHost(home.host), let trust = challenge.protectionSpace.serverTrust else { return completionHandler(.performDefaultHandling, nil) }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
    #endif
}

extension WorkspaceViewController: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        if let reason = whyNot(size: response.expectedContentLength) {
            completionHandler(nil)
            sayFailed(reason)
            return
        }
        guard let place = try? FileShelf.app.empty(FileNames.safe(suggestedFilename)) else { return completionHandler(nil) }
        busy = true
        // Not every server says how much is coming, and one may say the wrong number.
        let room = FileShelf.app.room
        let watch = download.progress.observe(\.completedUnitCount) { [weak self, weak download] progress, _ in
            guard progress.completedUnitCount > room else { return }
            DispatchQueue.main.async {
                guard let self, let download, self.download?.task === download else { return }
                download.cancel { _ in }
                self.endDownload(Self.tooLarge)
            }
        }
        self.download = (download, place, watch)
        completionHandler(place)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let done = self.download, done.task === download else { return }
        self.download = nil
        offer(done.file)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if self.download?.task === download { endDownload("Try again.") }
    }

    private func endDownload(_ reason: String) {
        FileShelf.app.forget(download?.file)
        download = nil
        busy = false
        sayFailed(reason)
    }
}

extension WorkspaceViewController: WKUIDelegate {
    /// A link for a new window. The app has one window: pages of the workspace open in it, everything else goes outside.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, route(url) {
            if url.path.hasPrefix("/uploads/") || url.path.hasPrefix("/api/") {
                webView.startDownload(using: action.request) { $0.delegate = self }
            } else {
                webView.load(action.request)
            }
        }
        return nil
    }

    /// The picture of the camera for the face check, for this workspace only. ".prompt": the web view asks about this workspace, besides the phone's own
    /// question about the app, which would hold for every workspace. Sound is refused: the web app does not use it.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(type == .camera && isInside && isOwnPage(frame) ? .prompt : .deny)
    }

    /// Such a window looks like the app itself. A page of another site gets none, and a frame of another site neither. prompt() is never shown.
    private func mayTalk(_ frame: WKFrameInfo) -> Bool { isInside && isOwn(frame.securityOrigin) && presentedViewController == nil }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard mayTalk(frame) else { return completionHandler() }
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard mayTalk(frame) else { return completionHandler(false) }
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        present(alert, animated: true)
    }
}
