import AppKit
import LocalLabCore
import UniformTypeIdentifiers
import WebKit

@MainActor
final class WorkspaceArchiveDownload: NSObject, WKDownloadDelegate {
    static let fileType = UTType(filenameExtension: WorkspaceArchiveFile.fileExtension, conformingTo: .data) ?? .data
    private var destinations: [ObjectIdentifier: WorkspaceArchiveDestination] = [:]

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        guard let view = download.webView, let window = view.window, TrustedNavigation.allows(view.url),
              response.mimeType == WorkspaceArchiveFile.mimeType else { completionHandler(nil); return }
        let panel = NSSavePanel()
        panel.title = "Save encrypted workspace"
        panel.allowedContentTypes = [Self.fileType]
        panel.nameFieldStringValue = "Local Lab Workspace." + WorkspaceArchiveFile.fileExtension
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self, result == .OK, let url = panel.url else {
                self?.notify(download, "cancelled"); completionHandler(nil); return
            }
            do {
                let destination = try WorkspaceArchiveDestination(url)
                self.destinations[ObjectIdentifier(download)] = destination
                completionHandler(destination.staged)
            } catch {
                self.notify(download, "failed")
                completionHandler(nil)
            }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let destination = destinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        do { try destination.publish(); notify(download, "saved") }
        catch { notify(download, "failed") }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard let destination = destinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        destination.discard()
        notify(download, "failed")
    }

    private func notify(_ download: WKDownload, _ outcome: String) {
        guard let view = download.webView, TrustedNavigation.allows(view.url) else { return }
        view.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('local-lab-workspace-file', {detail: outcome}))",
                                 arguments: ["outcome": outcome], in: nil, in: .page, completionHandler: nil)
    }

    deinit { for destination in destinations.values { destination.discard() } }
}
