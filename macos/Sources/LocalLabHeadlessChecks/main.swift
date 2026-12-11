import Darwin
import Foundation
import LocalLabCore

private enum CheckFailure: Error, CustomStringConvertible {
    case failed(String)
    var description: String { if case let .failed(message) = self { return message }; return "check failed" }
}

private final class SignalFixture: @unchecked Sendable {
    private let lock = NSLock()
    private var gone: Set<pid_t> = []
    private(set) var calls: [(pid_t, Int32)] = []
    func call(_ target: pid_t, _ value: Int32) -> Int32 {
        lock.lock(); defer { lock.unlock() }
        calls.append((target, value))
        let group = -target
        if group == 101 { errno = EPERM; return -1 }
        if value == SIGTERM || value == SIGKILL { gone.insert(group); return 0 }
        if gone.contains(group) { errno = ESRCH; return -1 }
        return 0
    }
}

@main
struct LocalLabHeadlessChecks {
    static func main() async throws {
        let oldSupport = getenv("LOCAL_LAB_DEVELOPMENT_SUPPORT").map { String(cString: $0) }
        defer {
            if let oldSupport { setenv("LOCAL_LAB_DEVELOPMENT_SUPPORT", oldSupport, 1) }
            else { unsetenv("LOCAL_LAB_DEVELOPMENT_SUPPORT") }
        }
        setenv("LOCAL_LAB_DEVELOPMENT_SUPPORT", "/private/tmp/local-lab-isolated-check", 1)
        let isolatedPaths = try AppPaths.live()
        try check(isolatedPaths.runtimeRoot.path == "/private/tmp/local-lab-isolated-check/Runtime", "explicit developer support path ignored")
        setenv("LOCAL_LAB_DEVELOPMENT_SUPPORT", "relative-path", 1)
        do { _ = try AppPaths.live(); throw CheckFailure.failed("relative isolation path accepted") }
        catch is CheckFailure { throw CheckFailure.failed("relative isolation path accepted") }
        catch { /* An invalid override must fail instead of using the installed runtime. */ }
        unsetenv("LOCAL_LAB_DEVELOPMENT_SUPPORT")
        try check(TrustedNavigation.allows(URL(string: "http://127.0.0.1:4173/app")), "trusted /app path rejected")
        try check(TrustedNavigation.allows(URL(string: "http://127.0.0.1:4173/app/assets/main.js")), "trusted child path rejected")
        try check(!TrustedNavigation.allows(URL(string: "http://localhost:4173/app/")), "lookalike host allowed")
        try check(!TrustedNavigation.allows(URL(string: "http://127.0.0.1:4173/application")), "lookalike path allowed")
        try check(!TrustedNavigation.allows(URL(string: "http://user@127.0.0.1:4173/app/")), "credential-bearing local navigation allowed")
        let shareID = "2b7126b9-caa1-4b94-8e0d-5b2531721721"
        try checkWorkspaceFile()
        try check(DisplayPreferences.reduceTransparencyScript(true) == "document.documentElement?.toggleAttribute('data-reduce-transparency', true);", "reduce transparency script changed")
        try check(DisplayPreferences.reduceTransparencyScript(false).hasSuffix("'data-reduce-transparency', false);"), "transparency restore script changed")
        let shareURL = URL(string: "local-lab-share://response/" + shareID)!
        try check(ResponseSharing.turnID(from: shareURL) == shareID, "selected response UUID rejected")
        let percentEncodedShareID = "%32" + String(shareID.dropFirst())
        let unsafeShareURLs: [String] = [
            "local-lab-share://response/\(shareID)?text=private",
            "local-lab-share://response/\(shareID)#private",
            "local-lab-share://user@response/\(shareID)",
            "local-lab-share://response:80/\(shareID)",
            "local-lab-share://response/\(shareID)/other",
            "local-lab-share://other/\(shareID)",
            "local-lab-share://response/not-a-uuid",
            "https://response/\(shareID)",
            "local-lab-share://response/\(shareID.uppercased())",
            "local-lab-share://response/\(percentEncodedShareID)"
        ]
        for value in unsafeShareURLs {
            let url = URL(string: value)
            try check(ResponseSharing.turnID(from: url) == nil, "unsafe sharing URL accepted")
        }
        let trustedApp = URL(string: "http://127.0.0.1:4173/app/")!
        try check(ResponseSharing.permitsRequest(url: shareURL, sourceURL: trustedApp, currentURL: trustedApp, isMainFrame: true, isLinkActivation: true), "trusted sharing click rejected")
        try check(!ResponseSharing.permitsRequest(url: shareURL, sourceURL: trustedApp, currentURL: trustedApp, isMainFrame: false, isLinkActivation: true), "subframe sharing allowed")
        try check(!ResponseSharing.permitsRequest(url: shareURL, sourceURL: trustedApp, currentURL: trustedApp, isMainFrame: true, isLinkActivation: false), "automatic sharing navigation allowed")
        try check(!ResponseSharing.permitsRequest(url: shareURL, sourceURL: URL(string: "https://example.org/"), currentURL: trustedApp, isMainFrame: true, isLinkActivation: true), "untrusted source sharing allowed")
        try check(!ResponseSharing.permitsRequest(url: shareURL, sourceURL: trustedApp, currentURL: URL(string: "http://127.0.0.1:4173/app/other"), isMainFrame: true, isLinkActivation: true), "stale document sharing allowed")
        try check(ResponseSharing.permitsText("Synthetic answer.\nSecond line."), "plain text sharing rejected")
        try check(!ResponseSharing.permitsText(" \n"), "empty sharing payload accepted")
        try check(!ResponseSharing.permitsText(String(repeating: "x", count: ResponseSharing.maximumTextLength + 1)), "oversized sharing payload accepted")
        try check(ResponseSharing.displayedTextScript(turnID: "';private()//") == nil, "unsafe turn identifier interpolated into DOM read")
        try check(ResponseSharing.displayedTextScript(turnID: shareID)?.contains("answer.innerText") == true, "sharing DOM read does not select displayed plain text")
        try check(ResponseSharing.displayedTextScript(turnID: shareID)?.contains("nodes.length !== 1") == true, "ambiguous sharing DOM selection allowed")

        try check(TrustedNavigation.isResearchSource(URL(string: "https://www.nasa.gov/mission/dart/")), "NASA source link unavailable")
        try check(TrustedNavigation.isResearchSource(URL(string: "https://en.wikipedia.org/w/index.php?oldid=123")), "revision link unavailable")
        try check(TrustedNavigation.isResearchSource(URL(string: "https://www.nga.gov/visit")), "trip visitor link unavailable")
        try check(TrustedNavigation.isResearchSource(URL(string: "https://gardens.si.edu/gardens/haupt-garden/")), "garden visitor link unavailable")
        try check(!TrustedNavigation.isResearchSource(URL(string: "https://www.nga.gov/unlisted")), "unlisted visitor page allowed")
        try check(!TrustedNavigation.isResearchSource(URL(string: "https://example.org/")), "unreviewed external host accepted")
        let previewSupport = FileManager.default.temporaryDirectory.appendingPathComponent("trend-port-check-" + UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: previewSupport, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: previewSupport) }
        let profileEnvironment = ["LOCAL_LAB_DEVELOPMENT_PORT_PROFILE": "trend", "LOCAL_LAB_DEVELOPMENT_SUPPORT": previewSupport.path]
        do { _ = try RuntimePorts.live(environment: profileEnvironment); throw CheckFailure.failed("unmarked development profile allowed") }
        catch is CheckFailure { throw CheckFailure.failed("unmarked development profile allowed") }
        catch { }
        try Data("{\"profile\":\"trend\",\"isolated\":true}".utf8).write(to: previewSupport.appendingPathComponent("development-profile.json"))
        let developmentPorts = try RuntimePorts.live(environment: profileEnvironment)
        try check(developmentPorts.api == 4174, "isolated development port ignored")

        let marker = "00000000-0000-0000-0000-000000000000"
        let arguments = RuntimeCommand.launcherArguments(launcher: URL(fileURLWithPath: "/tmp/launcher.mjs"), authorizeRelay: true, readyMarker: marker)
        try check(Array(arguments.suffix(3)) == ["--native-ready", marker, "--relay-consent"], "explicit consent/ready arguments missing")

        let injected = SignalFixture()
        let cleanup = await ProcessGroupCleanup.stop(
            groups: [101, 202], grace: .milliseconds(20), killWait: .milliseconds(20),
            signal: { [injected] target, value in injected.call(target, value) }
        )
        try check(cleanup.unresolvedGroups == [101], "injected EPERM did not fail closed")
        try check(injected.calls.contains { $0.0 == -202 && $0.1 == SIGTERM }, "EPERM skipped another owned group")

        let termination = await MainActor.run { TerminationGate() }
        try await MainActor.run {
            try check(termination.beginRequest(), "first quit request did not begin cleanup")
            try check(!termination.beginRequest(), "second quit request bypassed pending cleanup")
            try check(termination.isPending, "second quit request cleared pending cleanup")
            termination.resolve(allowed: false)
            try check(!termination.isPending, "failed cleanup did not release the cancelled termination request")
            try check(termination.beginRequest(), "a later quit could not retry cleanup")
        }

        guard CommandLine.arguments.count == 2 else { throw CheckFailure.failed("pass LocalLabProcessHelper path") }
        try await checkRealOrphan(helper: URL(fileURLWithPath: CommandLine.arguments[1]))
        try checkRuntimeInspection()
        print("Local Lab headless checks passed (navigation, selected-response sharing, consent, runtime inspection, double-quit gate, injected cleanup, real orphan cleanup).")
    }

    private static func checkWorkspaceFile() throws {
        let page = TrustedNavigation.app
        let origin = TrustedNavigation.origin.absoluteString
        let uuid = UUID().uuidString
        let blob = URL(string: "blob:" + origin + "/" + uuid)
        try check(WorkspaceArchiveFile.permitsBlob(blob, from: page, in: page, mainFrame: true), "workspace blob not recognized")
        try check(!WorkspaceArchiveFile.permitsBlob(blob, from: page, in: page, mainFrame: false), "subframe archive allowed")
        try check(!WorkspaceArchiveFile.permitsBlob(URL(string: "blob:https://example.org/" + uuid), from: page, in: page, mainFrame: true), "external archive blob allowed")
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(uuid)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("example." + WorkspaceArchiveFile.fileExtension)
        let first = try WorkspaceArchiveDestination(url)
        try Data([1]).write(to: first.staged)
        try first.publish()
        let cancelled = try WorkspaceArchiveDestination(url)
        try Data([9]).write(to: cancelled.staged)
        cancelled.discard()
        let preserved = try Data(contentsOf: url)
        try check(preserved == Data([1]), "cancelling export changed the previous backup")
        let second = try WorkspaceArchiveDestination(url)
        try Data([2]).write(to: second.staged)
        try second.publish()
        let replaced = try Data(contentsOf: url)
        try check(replaced == Data([2]), "completed export did not replace the user-selected backup")
    }

    private static func checkRealOrphan(helper: URL) async throws {
        try check(FileManager.default.isExecutableFile(atPath: helper.path), "process helper is not executable")
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let pidFile = directory.appendingPathComponent("descendant-pid")
        let process = Process()
        process.executableURL = helper
        process.arguments = ["/bin/sh", "-c", "sleep 5 & echo $! > \"$1\"; exit 0", "fixture", pidFile.path]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run(); process.waitUntilExit()
        let child = try await waitForPID(in: pidFile)
        try check(kill(child, 0) == 0, "orphan fixture did not start")
        let result = await ProcessGroupCleanup.stop(groups: [process.processIdentifier])
        try check(result.succeeded, "owned orphan group was not confirmed stopped: \(result)")
        try check(kill(child, 0) == -1 && errno == ESRCH, "owned orphan descendant remains")
    }

    private static func checkRuntimeInspection() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let paths = AppPaths(applicationSupport: directory)
        let app = directory.appendingPathComponent("Local Lab.app", isDirectory: true)
        let pack = directory.appendingPathComponent("Local Lab Chat Pack", isDirectory: true)
        try check(RuntimeInspection.chatPack(beside: app) == nil, "small app offered a missing pack")
        try FileManager.default.createDirectory(at: pack, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: pack.appendingPathComponent("chat-pack.json"))
        try check(RuntimeInspection.chatPack(beside: app) == pack, "included chat pack was missing from onboarding")
        try check(RuntimeInspection.inspect(paths) == .absent, "fresh support directory is not absent")
        try FileManager.default.createDirectory(at: paths.launcher.deletingLastPathComponent(), withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: paths.launcher.path, contents: Data())
        let node = paths.runtimeRoot.appendingPathComponent("node")
        FileManager.default.createFile(atPath: node.path, contents: Data("#!/bin/sh\n".utf8), attributes: [.posixPermissions: 0o700])
        try FileManager.default.createDirectory(at: paths.nodePathRecord.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(node.path.utf8).write(to: paths.nodePathRecord)
        try check(RuntimeInspection.inspect(paths) == .ready(node: node, relayReady: false), "valid runtime was not recognized")
    }

    private static func waitForPID(in file: URL) async throws -> pid_t {
        for _ in 0..<100 {
            if let value = try? String(contentsOf: file, encoding: .utf8), let pid = pid_t(value.trimmingCharacters(in: .whitespacesAndNewlines)) { return pid }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw CheckFailure.failed("orphan fixture did not publish its PID")
    }

    private static func check(_ condition: @autoclosure () -> Bool, _ message: String) throws {
        if !condition() { throw CheckFailure.failed(message) }
    }
}
