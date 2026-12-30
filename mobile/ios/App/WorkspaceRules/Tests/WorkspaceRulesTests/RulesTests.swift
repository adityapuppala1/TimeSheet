import Foundation
import XCTest
@testable import WorkspaceRules

/// The cases are in mobile/rules/cases.json, which the Android app's tests read too.
final class RulesTests: XCTestCase {
    private struct Address: Decodable { let typed: String; let origin: String?; let error: String?; let debug: String? }
    private struct Step: Decodable { let at: String; let url: String; let page: String; let frame: String }
    private struct Host: Decodable { let host: String; let `is`: Bool }
    private struct Cases: Decodable { let addresses: [Address]; let development: [Host]; let navigation: [Step] }

    private func cases() throws -> Cases {
        // This file is mobile/ios/App/WorkspaceRules/Tests/WorkspaceRulesTests/RulesTests.swift.
        var folder = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { folder.deleteLastPathComponent() }
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: folder.appendingPathComponent("rules/cases.json")))
    }

    private func answer(_ typed: String, allowHttp: Bool) -> String {
        do { return try WorkspaceAddress.toOrigin(typed, allowHttp: allowHttp) } catch { return (error as? WorkspaceAddress.Problem)?.rawValue ?? "?" }
    }

    func testAddresses() throws {
        for one in try cases().addresses {
            let release = try XCTUnwrap(one.origin ?? one.error)
            XCTAssertEqual(answer(one.typed, allowHttp: false), release, one.typed)
            XCTAssertEqual(answer(one.typed, allowHttp: true), one.debug ?? release, one.typed)
        }
    }

    func testDevelopment() throws {
        for one in try cases().development { XCTAssertEqual(WorkspaceAddress.isDevelopmentHost(one.host), one.is, one.host) }
        XCTAssertFalse(WorkspaceAddress.isDevelopmentHost(nil))
    }

    func testNavigation() throws {
        for one in try cases().navigation {
            XCTAssertEqual(NavigationRules.forPage(one.at, one.url).rawValue, one.page, "page \(one.url)")
            XCTAssertEqual(NavigationRules.forFrame(one.at, one.url).rawValue, one.frame, "frame \(one.url)")
        }
    }

    func testFileNames() {
        XCTAssertEqual(FileNames.safe("payslip.pdf"), "payslip.pdf")
        XCTAssertEqual(FileNames.safe("../../etc/passwd"), "passwd")
        XCTAssertEqual(FileNames.safe("invoice\u{202E}fdp.exe"), "invoicefdp.exe")
        XCTAssertEqual(FileNames.safe("a:b?c.txt"), "a_b_c.txt")
        XCTAssertEqual(FileNames.safe(".."), "file")
        XCTAssertEqual(FileNames.safe(nil), "file")
        XCTAssertTrue(FileNames.safe(String(repeating: "ä", count: 400) + ".pdf").hasSuffix(".pdf"))
        XCTAssertLessThanOrEqual(FileNames.safe(String(repeating: "ä", count: 400) + ".pdf").count, 100)
    }
}
