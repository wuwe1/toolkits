// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "porthole",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "porthole",
            exclude: ["Info.plist"],
            linkerSettings: [
                // A command-line tool has no bundle; macOS reads the camera
                // usage string from an __info_plist section in the binary.
                .unsafeFlags([
                    "-Xlinker", "-sectcreate",
                    "-Xlinker", "__TEXT",
                    "-Xlinker", "__info_plist",
                    "-Xlinker", "Sources/porthole/Info.plist",
                ]),
            ]
        ),
    ]
)
