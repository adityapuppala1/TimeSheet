import Foundation
import XCTest
@testable import WorkspaceRules

/// The cases are in mobile/rules/widget-cases.json, which the Android app's tests read too.
final class DayRecordTests: XCTestCase {
    private func cases(_ name: String) throws -> [[String: Any]] {
        // This file is mobile/ios/App/WorkspaceRules/Tests/WorkspaceRulesTests/DayRecordTests.swift.
        var folder = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { folder.deleteLastPathComponent() }
        let file = try JSONSerialization.jsonObject(with: Data(contentsOf: folder.appendingPathComponent("rules/widget-cases.json"))) as? [String: Any]
        return try XCTUnwrap(file?[name] as? [[String: Any]])
    }

    private func record(_ item: [String: Any]) throws -> DayRecord? {
        DayRecord(String(decoding: try JSONSerialization.data(withJSONObject: XCTUnwrap(item["record"])), as: UTF8.self))
    }

    private func times(_ item: [String: Any], _ name: String) -> [Int64] { (item[name] as? [NSNumber] ?? []).map(\.int64Value) }

    func testWhatMayBeShownAndUntilWhen() throws {
        for item in try cases("good") {
            let name = item["name"] as? String ?? "?"
            let taken = try XCTUnwrap(record(item), name)
            let kept = try XCTUnwrap(DayRecord(taken.text), name)
            XCTAssertEqual(taken, kept, name)
            XCTAssertEqual(taken.endsAt, (item["ends"] as? NSNumber)?.int64Value, name)
            XCTAssertEqual(taken.act.rawValue, item["act"] as? String, name)
            for at in times(item, "shown") { XCTAssertTrue(taken.isShown(at: at), "\(name) at \(at)") }
            for at in times(item, "old") { XCTAssertFalse(taken.isShown(at: at), "\(name) at \(at)") }
            guard let leave = item["leave"] as? [[Any]] else { continue }
            XCTAssertEqual(taken.leave.map(\.name), leave.map { $0[0] as? String ?? "?" }, name)
            XCTAssertEqual(taken.leave.map(\.left), leave.map { ($0[1] as? NSNumber)?.doubleValue ?? .nan }, name)
        }
    }

    func testWhatIsRefused() throws {
        for item in try cases("refused") { XCTAssertNil(try record(item), item["name"] as? String ?? "?") }
        XCTAssertNil(DayRecord("no record"))
        XCTAssertNil(DayRecord("[]"))
        XCTAssertNil(DayRecord(String(repeating: " ", count: DayRecord.longest + 1)))
    }
}
