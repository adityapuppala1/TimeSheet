import Foundation
import WorkspaceRules

/// Asks GET /api/health whether a TimeSphere answers at an address. Sends no cookie, stores none and follows no redirect.
final class WorkspaceCheck: NSObject, URLSessionTaskDelegate {
    enum Answer { case fine; case refused(code: String, sentTo: String?) }

    private struct Health: Decodable { let ok: Bool; let version: String }
    private let origin: String

    init(origin: String) { self.origin = origin }

    func ask() async -> Answer {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 10
        configuration.timeoutIntervalForResource = 20
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        guard let url = URL(string: origin + "/api/health") else { return .refused(code: "INVALID", sentTo: nil) }
        do {
            let (data, response) = try await session.data(from: url)
            guard let http = response as? HTTPURLResponse else { return .refused(code: "NO_ANSWER", sentTo: nil) }
            if (300..<400).contains(http.statusCode) {
                let sentTo = NavigationRules.originOf(http.value(forHTTPHeaderField: "Location"))
                return sentTo == nil || sentTo == origin ? .refused(code: "NOT_TIMESPHERE", sentTo: nil) : .refused(code: "SENT_ELSEWHERE", sentTo: sentTo)
            }
            if http.statusCode != 200 { return .refused(code: http.statusCode >= 500 ? "NOT_READY" : "NOT_TIMESPHERE", sentTo: nil) }
            guard data.count <= 4096, let health = try? JSONDecoder().decode(Health.self, from: data), health.ok, !health.version.isEmpty else {
                return .refused(code: "NOT_TIMESPHERE", sentTo: nil)
            }
            return .fine
        } catch let error as URLError {
            return .refused(code: Self.code(error), sentTo: nil)
        } catch {
            return .refused(code: "NO_ANSWER", sentTo: nil)
        }
    }

    private static func code(_ error: URLError) -> String {
        switch error.code {
        case .cannotFindHost, .dnsLookupFailed: return "NOT_FOUND"
        case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateHasUnknownRoot,
             .serverCertificateNotYetValid, .clientCertificateRequired, .clientCertificateRejected, .appTransportSecurityRequiresSecureConnection:
            return "NOT_SECURE"
        default: return "NO_ANSWER"
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
}
