import Foundation

public struct RuntimePorts: Sendable, Equatable {
    public let api: Int
    public static func live(environment: [String: String] = ProcessInfo.processInfo.environment) throws -> RuntimePorts {
        guard let profile = environment["LOCAL_LAB_DEVELOPMENT_PORT_PROFILE"] else { return RuntimePorts(api: 4173) }
        guard profile == "trend", let support = environment["LOCAL_LAB_DEVELOPMENT_SUPPORT"], support.hasPrefix("/") else { throw invalid() }
        let url = URL(fileURLWithPath: support, isDirectory: true)
        guard url.standardizedFileURL.path == url.resolvingSymlinksInPath().path,
              let data = try? Data(contentsOf: url.appendingPathComponent("development-profile.json")),
              let marker = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              marker["profile"] as? String == "trend", marker["isolated"] as? Bool == true else { throw invalid() }
        return RuntimePorts(api: 4174)
    }
    private static func invalid() -> NSError { NSError(domain: "LocalLabPorts", code: 1, userInfo: [NSLocalizedDescriptionKey: "Alternate ports require an explicit isolated trend preview directory."]) }
}
