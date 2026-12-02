// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "AIbertRemoteCredentials",
  platforms: [.macOS(.v12), .iOS(.v16)],
  products: [
    .library(name: "AIbertRemoteCredentials", targets: ["AIbertRemoteCredentials"]),
    .executable(name: "aibert-macos-remote-credentials", targets: ["CredentialHost"]),
    .executable(name: "aibert-remote-unlock-inspect", targets: ["UnlockInspect"]),
  ],
  dependencies: [.package(url: "https://github.com/airsidemobile/JOSESwift.git", exact: "3.0.0")],
  targets: [
    .target(name: "DesktopNativeCaller"),
    .executableTarget(name: "CredentialHost", dependencies: ["AIbertRemoteCredentials", "DesktopNativeCaller"]),
    .executableTarget(name: "UnlockInspect", dependencies: ["AIbertRemoteCredentials"]),
    .target(name: "AIbertRemoteCredentials", dependencies: ["JOSESwift"], resources: [.process("Resources")]),
    .testTarget(name: "AIbertRemoteCredentialsTests", dependencies: ["AIbertRemoteCredentials"]),
  ]
)
