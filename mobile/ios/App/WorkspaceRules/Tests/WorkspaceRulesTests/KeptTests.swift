import Foundation
import XCTest
@testable import WorkspaceRules

final class KeptTests: XCTestCase {
    private var folder: URL!
    private var before: UserDefaults!
    private var suite = ""

    override func setUpWithError() throws {
        suite = "kept-" + UUID().uuidString
        before = try XCTUnwrap(UserDefaults(suiteName: suite))
        folder = FileManager.default.temporaryDirectory.appendingPathComponent(suite, isDirectory: true)
    }

    override func tearDownWithError() throws {
        before.removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: folder)
    }

    private func kept() -> Kept { Kept(folder: folder, before: before) }

    func testStaysAfterANewStart() {
        kept().changeWorkspaces { $0 = ["https://a.example.com"] }
        kept().setKey(Data("one".utf8), of: "https://a.example.com")
        XCTAssertEqual(kept().workspaces, ["https://a.example.com"])
        XCTAssertEqual(kept().key(of: "https://a.example.com"), Data("one".utf8))
        kept().setKey(nil, of: "https://a.example.com")
        XCTAssertNil(kept().key(of: "https://a.example.com"))
    }

    func testOldValuesAreMovedOnce() {
        before.set(["https://b.example.com", "https://a.example.com"], forKey: "workspaces")
        before.set(Data("old".utf8), forKey: "sign-in key https://a.example.com")
        before.set("stays", forKey: "something else")
        XCTAssertEqual(kept().workspaces, ["https://b.example.com", "https://a.example.com"])
        XCTAssertNil(before.object(forKey: "workspaces"))
        XCTAssertNil(before.object(forKey: "sign-in key https://a.example.com"))
        XCTAssertEqual(before.string(forKey: "something else"), "stays")
        XCTAssertEqual(kept().key(of: "https://a.example.com"), Data("old".utf8))
    }

    func testNoBackupTakesIt() throws {
        kept().changeWorkspaces { $0 = ["https://a.example.com"] }
        kept().changeWorkspaces { $0.append("https://b.example.com") }
        XCTAssertEqual(try folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
    }

    func testABrokenFileIsAnEmptyOne() throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("{".utf8).write(to: folder.appendingPathComponent("kept.json"))
        XCTAssertEqual(kept().workspaces, [])
    }
}
