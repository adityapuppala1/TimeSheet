import Foundation
import XCTest
@testable import WorkspaceRules

/// The same cases as Android's FileShelfTest.java.
final class FileShelfTests: XCTestCase {
    private var phone: URL!
    private var now = Date(timeIntervalSince1970: 1_800_000_000)
    private var shelf: FileShelf!

    override func setUpWithError() throws {
        phone = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: phone, withIntermediateDirectories: true)
        shelf = FileShelf(cache: phone) { [unowned self] in self.now }
    }

    override func tearDownWithError() throws { try FileManager.default.removeItem(at: phone) }

    private func file(_ name: String) throws -> URL {
        let file = try shelf.empty(name)
        try Data("secret".utf8).write(to: file)
        return file
    }

    private func isThere(_ file: URL) -> Bool { FileManager.default.fileExists(atPath: file.path) }

    func testCancelLeavesNothing() throws {
        let one = try file("payslip.pdf"), two = try file("payslip.pdf")
        shelf.forget(one)
        XCTAssertFalse(isThere(one.deletingLastPathComponent()))
        XCTAssertTrue(isThere(two))
    }

    func testOpenedFilesStayForAnHour() throws {
        let opened = try file("payslip.pdf"), undecided = try file("x.pdf")
        shelf.lend(opened)
        now += FileShelf.lentFor - 1
        shelf.tidy()
        XCTAssertTrue(isThere(opened))
        XCTAssertFalse(isThere(undecided))
        now += 2
        shelf.tidy()
        XCTAssertFalse(isThere(opened))
    }

    func testOpenedFilesHaveALimit() throws {
        var opened: [URL] = []
        for i in 0..<(FileShelf.lentAtMost + 2) {
            opened.append(try file("\(i).pdf"))
            shelf.lend(opened[i])
            now += 1
        }
        XCTAssertEqual(opened.map(isThere), [false, false] + Array(repeating: true, count: FileShelf.lentAtMost))
    }

    func testClearTakesEverything() throws {
        let opened = try file("a.pdf"), waiting = try file("b.pdf")
        shelf.lend(opened)
        shelf.clear()
        XCTAssertFalse(isThere(opened) || isThere(waiting))
    }

    func testForgetsOnlyItsOwn() throws {
        let other = phone.appendingPathComponent("other.txt")
        try Data().write(to: other)
        shelf.forget(other)
        shelf.forget(phone.appendingPathComponent("downloads/../other.txt"))
        XCTAssertTrue(isThere(other))
    }

    func testLimits() {
        XCTAssertEqual(FileShelf.room(free: .max), FileShelf.largest)
        XCTAssertEqual(FileShelf.room(free: 100), 50)
        for _ in 0..<FileShelf.aMinuteAtMost { XCTAssertTrue(shelf.mayTakeAnother()) }
        XCTAssertFalse(shelf.mayTakeAnother())
        now += 61
        XCTAssertTrue(shelf.mayTakeAnother())
    }
}
