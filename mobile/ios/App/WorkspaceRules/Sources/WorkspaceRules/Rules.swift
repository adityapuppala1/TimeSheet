import Foundation

/// The same rules as in Android's WorkspaceAddress.java and NavigationRules.java. Both are tested with mobile/rules/cases.json: change them together.

private func matches(_ text: String, _ pattern: String) -> [String?]? {
    guard let regex = try? NSRegularExpression(pattern: pattern),
          let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
    return (0..<match.numberOfRanges).map { Range(match.range(at: $0), in: text).map { String(text[$0]) } }
}

/// What somebody typed as the address of a workspace, made into an origin such as https://hr.example.com, or refused.
public enum WorkspaceAddress {
    public enum Problem: String, Error {
        case empty = "EMPTY"
        case notHttps = "NOT_HTTPS"
        case notPlain = "NOT_PLAIN"
        case invalid = "INVALID"
    }

    public static func toOrigin(_ typed: String, allowHttp: Bool = false) throws -> String {
        var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { throw Problem.empty }
        if text.count > 2048 { throw Problem.invalid }

        var scheme = "https"
        if let withScheme = matches(text, "\\A([a-zA-Z][a-zA-Z0-9+.-]*)://"), let whole = withScheme[0], let name = withScheme[1] {
            scheme = name.lowercased()
            text.removeFirst(whole.count)
        }
        let http = scheme == "http"
        if !http && scheme != "https" { throw Problem.invalid }

        let authority = String(text.prefix { !"/?#".contains($0) }).lowercased()
        if !authority.unicodeScalars.allSatisfy({ $0.isASCII }) { throw Problem.notPlain }
        guard let parts = matches(authority, "\\A([a-z0-9.-]+?)\\.?(?::([0-9]{1,8}))?\\z"), let host = parts[1], isHost(host) else { throw Problem.invalid }

        let usual = http ? 80 : 443
        let port = parts[2].flatMap { Int($0) } ?? usual
        if port < 1 || port > 65535 { throw Problem.invalid }
        if http && !(allowHttp && isDevelopmentHost(host)) { throw Problem.notHttps }
        return "\(scheme)://\(host)\(port == usual ? "" : ":\(port)")"
    }

    /// A server on somebody's own desk: this phone or an address of a private network (RFC 1918). Only for these does a debug build take a certificate the
    /// phone does not trust. Everything with a real name needs a good certificate in every build.
    public static func isDevelopmentHost(_ host: String?) -> Bool {
        guard let host = host?.lowercased() else { return false }
        if host == "localhost" || host == "127.0.0.1" { return true }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 4, parts.allSatisfy({ matches($0, ipv4Part) != nil }), let second = Int(parts[1]) else { return false }
        return parts[0] == "10" || (parts[0] == "192" && second == 168) || (parts[0] == "172" && (16...31).contains(second))
    }

    private static let ipv4Part = "\\A(?:0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])\\z"

    private static func isHost(_ host: String) -> Bool {
        if host.count > 253 { return false }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        if !labels.allSatisfy({ matches($0, "\\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\z") != nil }) { return false }
        // A browser reads a host whose last part is a number as an IP address. Only the full form is taken.
        guard let last = labels.last, matches(last, "\\A(?:[0-9]+|0x[0-9a-f]*)\\z") != nil else { return true }
        return labels.count == 4 && labels.allSatisfy { matches($0, ipv4Part) != nil }
    }
}

/// Where an address may open, seen from the workspace that is on the screen.
public enum NavigationRules {
    public enum Where: String {
        case inside = "INSIDE"
        case browser = "BROWSER"
        case app = "APP"
        case signOn = "SIGN_ON"
        case workspaces = "WORKSPACES"
        case blocked = "BLOCKED"
    }

    public static let workspacesLink = "timesphere-app://workspaces"
    private static let web = "\\A([hH][tT][tT][pP][sS]?)://([a-zA-Z0-9._-]+|\\[[0-9a-fA-F:.]+\\])(?::([0-9]{1,5}))?(?=[/?#]|\\z)"

    /// Scheme, host and port, without the usual port. nil: not a plain web address.
    public static func originOf(_ url: String?) -> String? {
        guard let url, let parts = matches(url, web), let scheme = parts[1]?.lowercased(), let host = parts[2]?.lowercased() else { return nil }
        let usual = scheme == "https" ? 443 : 80
        let port = parts[3].flatMap { Int($0) } ?? usual
        return "\(scheme)://\(host)\(port == usual ? "" : ":\(port)")"
    }

    public static func isInside(_ workspace: String, _ url: String?) -> Bool {
        originOf(url) == workspace
    }

    /// The page itself.
    public static func forPage(_ workspace: String, _ url: String?) -> Where {
        guard let url else { return .blocked }
        if url == workspacesLink { return .workspaces }
        guard let origin = originOf(url) else { return url.hasPrefix("mailto:") || url.hasPrefix("tel:") ? .app : .blocked }
        if origin != workspace { return .browser }
        return isSignOn(url) ? .signOn : .inside
    }

    /// A frame in the page. Which https sites may be framed is said by the workspace's own content policy.
    public static func forFrame(_ workspace: String, _ url: String?) -> Where {
        guard let url else { return .blocked }
        if url.hasPrefix("blob:") || url.hasPrefix("data:") || url == "about:blank" || url == "about:srcdoc" { return .inside }
        guard let origin = originOf(url) else { return .blocked }
        if origin == workspace { return isSignOn(url) ? .blocked : .inside }
        return origin.hasPrefix("https://") ? .inside : .blocked
    }

    private static func isSignOn(_ url: String) -> Bool {
        guard let whole = matches(url, web)?[0] else { return false }
        return matches(String(url.dropFirst(whole.count)).lowercased(), "\\A/api/auth/sso/[^/?#]+/start/?(?:[?#].*)?\\z") != nil
    }
}

/// Names of downloaded files. They come from a page or a server, so they are never used as a path.
public enum FileNames {
    public static func safe(_ name: String?) -> String {
        let last = (name ?? "").components(separatedBy: CharacterSet(charactersIn: "/\\")).last ?? ""
        // Control and direction characters can hide the real ending.
        let hidden = CharacterSet.controlCharacters.union(.newlines)
        var clean = String(String.UnicodeScalarView(last.unicodeScalars.filter { !hidden.contains($0) && $0.properties.generalCategory != .format }))
        clean = String(clean.map { ":*?\"<>|".contains($0) ? "_" : $0 })
        clean = String(clean.drop { $0 == "." || $0.isWhitespace }).trimmingCharacters(in: .whitespaces)
        if clean.isEmpty { return "file" }
        if clean.count <= 100 { return clean }
        let ending = clean.lastIndex(of: ".").map { String(clean[$0...]) }.flatMap { $0.count <= 12 ? $0 : nil } ?? ""
        return String(clean.prefix(100 - ending.count)) + ending
    }
}
