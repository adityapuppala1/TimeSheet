import XCTest
@testable import WorkspaceRules

final class KeyMessageTests: XCTestCase {
    func testIsTheLinesTheServerExpects() {
        let message = KeyMessage.of(.signIn, origin: "https://acme.example.com", workspaceId: "org1", keyId: "key1", challenge: "abc_-9")
        XCTAssertEqual(message.map { String(decoding: $0, as: UTF8.self) }, "timesphere-device-key-v1\nsign-in\nhttps://acme.example.com\norg1\nkey1\nabc_-9")
    }

    func testRefusesPartsThatCouldMakeAnotherMessage() {
        for bad in ["", "a\nb", "a\rb", "a b", "ä", String(repeating: "a", count: 513)] {
            XCTAssertNil(KeyMessage.of(.add, origin: "https://a.example", workspaceId: "org", keyId: "key", challenge: bad))
        }
    }
}
