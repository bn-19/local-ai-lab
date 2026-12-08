import Foundation

public enum WorkspaceArchiveFile {
    public static let fileExtension = "locallab"
    public static let mimeType = "application/vnd.local-lab.workspace"

    public static func permitsBlob(_ url: URL?, from frame: URL?, in page: URL?, mainFrame: Bool) -> Bool {
        guard mainFrame, TrustedNavigation.allows(frame), TrustedNavigation.allows(page),
              let url, url.scheme == "blob" else { return false }
        let prefix = "blob:" + TrustedNavigation.origin.absoluteString + "/"
        guard url.absoluteString.hasPrefix(prefix) else { return false }
        let id = String(url.absoluteString.dropFirst(prefix.count))
        return id.count == 36 && UUID(uuidString: id) != nil
    }
}

// WebKit needs a previously unused destination. Publish the complete file
// only after WebKit finishes, including when the user chose to replace a backup.
public struct WorkspaceArchiveDestination {
    public let staged: URL
    private let directory: URL
    private let destination: URL
    private let replacing: Bool

    public init(_ destination: URL) throws {
        self.destination = destination
        let files = FileManager.default
        replacing = files.fileExists(atPath: destination.path)
        directory = try files.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: destination, create: true)
        staged = directory.appendingPathComponent("archive")
    }

    public func publish() throws {
        defer { discard() }
        let files = FileManager.default
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: staged.path)
        if replacing {
            _ = try files.replaceItemAt(destination, withItemAt: staged, options: .usingNewMetadataOnly)
        } else {
            try files.moveItem(at: staged, to: destination)
        }
    }

    public func discard() { try? FileManager.default.removeItem(at: directory) }
}
