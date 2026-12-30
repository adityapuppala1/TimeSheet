// swift-tools-version: 5.9
import PackageDescription

// The rules on their own, so that "swift test" checks them without a phone, a simulator or Capacitor.
let package = Package(
    name: "WorkspaceRules",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "WorkspaceRules", targets: ["WorkspaceRules"])],
    targets: [
        .target(name: "WorkspaceRules"),
        .testTarget(name: "WorkspaceRulesTests", dependencies: ["WorkspaceRules"])
    ]
)
