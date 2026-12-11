import AppKit
import LocalLabCore
import SwiftUI
import UniformTypeIdentifiers
import WebKit

struct LocalWorkspaceView: NSViewRepresentable {
    let session: WebSession

    func makeCoordinator() -> Coordinator { Coordinator(token: session.token) }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.userContentController.addUserScript(
            WKUserScript(source: Self.pairingScript(token: session.token), injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: DisplayPreferences.reduceTransparencyScript(NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency),
                injectionTime: .atDocumentStart, forMainFrameOnly: true
            )
        )
        configuration.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "accountCredential")
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        context.coordinator.observeDisplayPreferences(of: webView)
        webView.uiDelegate = context.coordinator
        webView.isInspectable = false
        webView.load(URLRequest(url: TrustedNavigation.app, cachePolicy: .reloadIgnoringLocalCacheData))
        return webView
    }

    private static func pairingScript(token: String) -> String {
        guard let port = TrustedNavigation.port, let data = try? JSONSerialization.data(withJSONObject: [token]),
              let json = String(data: data, encoding: .utf8) else { return "" }
        return """
        (() => {
          const token = \(json)[0];
          const trusted = location.protocol === 'http:' && location.hostname === '127.0.0.1' &&
            location.port === '\(port)' && (location.pathname === '/app' || location.pathname === '/app/' || location.pathname.startsWith('/app/'));
          if (!trusted) return;
          Object.defineProperty(window, 'localLabNativeCapabilities', {
            value: Object.freeze({shareResponse:true,protectedAccountReturn:true,workspaceFileSave:true}), writable: false, configurable: false
          });
          window.addEventListener('local-lab-web-ready', () => {
            const trusted = location.protocol === 'http:' && location.hostname === '127.0.0.1' &&
              location.port === '\(port)' && (location.pathname === '/app' || location.pathname === '/app/' || location.pathname.startsWith('/app/'));
            if (!trusted) return;
            const input = document.getElementById('pair-token');
            const form = document.getElementById('pair-form');
            if (!input || !form) return;
            input.value = token;
            form.requestSubmit();
          }, { once: true });
        })();
        """
    }

    func updateNSView(_ webView: WKWebView, context: Context) {
        context.coordinator.token = session.token
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, NSSharingServicePickerDelegate, WKScriptMessageHandlerWithReply {
        var token: String
        private var sharingPicker: NSSharingServicePicker?
        private let archiveDownloads = WorkspaceArchiveDownload()
        private weak var displayedWebView: WKWebView?
        private var displayObserver: NSObjectProtocol?
        init(token: String) { self.token = token }

        deinit {
            if let displayObserver { NSWorkspace.shared.notificationCenter.removeObserver(displayObserver) }
        }

        /// Follows System Settings > Accessibility > Display > Reduce transparency
        /// while the window is open; the page falls back to opaque surfaces.
        @MainActor func observeDisplayPreferences(of webView: WKWebView) {
            displayedWebView = webView
            guard displayObserver == nil else { return }
            displayObserver = NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main
            ) { [weak self] _ in
                Task { @MainActor in self?.applyDisplayPreferences() }
            }
        }

        @MainActor private func applyDisplayPreferences() {
            guard let webView = displayedWebView, TrustedNavigation.allows(webView.url) else { return }
            let reduce = NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
            webView.evaluateJavaScript(DisplayPreferences.reduceTransparencyScript(reduce), completionHandler: nil)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            // The document-start script holds the value from window creation; correct
            // it after reloads in case the setting changed since.
            applyDisplayPreferences()
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
            guard message.frameInfo.isMainFrame, TrustedNavigation.allows(message.frameInfo.request.url),
                  let input = message.body as? [String:String], let action = input["action"] else {
                replyHandler(nil, "Untrusted credential request"); return
            }
            do { replyHandler(try AccountCredential.perform(action, credential: input["credential"]), nil) }
            catch { replyHandler(nil, "Protected account storage is unavailable. Sign in with your password.") }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            if navigationAction.shouldPerformDownload {
                let allowed = navigationAction.navigationType == .linkActivated && WorkspaceArchiveFile.permitsBlob(navigationAction.request.url,
                    from: navigationAction.sourceFrame.request.url, in: webView.url, mainFrame: navigationAction.sourceFrame.isMainFrame)
                decisionHandler(allowed ? .download : .cancel)
                return
            }
            if navigationAction.request.url?.scheme == "local-lab-share" {
                decisionHandler(.cancel)
                guard sharingPicker == nil,
                      ResponseSharing.permitsRequest(
                        url: navigationAction.request.url,
                        sourceURL: navigationAction.sourceFrame.request.url,
                        currentURL: webView.url,
                        isMainFrame: navigationAction.sourceFrame.isMainFrame,
                        isLinkActivation: navigationAction.navigationType == .linkActivated
                      ),
                      let turnID = ResponseSharing.turnID(from: navigationAction.request.url),
                      let script = ResponseSharing.displayedTextScript(turnID: turnID) else { return }
                let sourceURL = webView.url
                webView.evaluateJavaScript(script) { [weak self, weak webView] result, error in
                    guard error == nil, let self, let webView,
                          self.sharingPicker == nil, webView.url == sourceURL,
                          TrustedNavigation.allows(webView.url),
                          let text = result as? String, ResponseSharing.permitsText(text) else { return }
                    let picker = NSSharingServicePicker(items: [text])
                    picker.delegate = self
                    self.sharingPicker = picker
                    picker.show(relativeTo: NSRect(x: webView.bounds.midX, y: webView.bounds.midY, width: 1, height: 1), of: webView, preferredEdge: .minY)
                }
                return
            }
            if navigationAction.navigationType == .linkActivated,
               navigationAction.sourceFrame.isMainFrame,
               TrustedNavigation.allows(navigationAction.sourceFrame.request.url),
               let url = navigationAction.request.url, url.scheme == "https",
               url.user == nil, url.password == nil, url.port == nil {
                decisionHandler(.cancel)
                if TrustedNavigation.isResearchSource(url) {
                    NSWorkspace.shared.open(url)
                } else {
                    Task { @MainActor in
                        guard var endpoint = URLComponents(url: TrustedNavigation.origin, resolvingAgainstBaseURL: false) else { return }
                        endpoint.path = "/api/conversations/trip-source"
                        endpoint.queryItems = [URLQueryItem(name: "url", value: url.absoluteString)]
                        guard let lookup = endpoint.url else { return }
                        var request = URLRequest(url: lookup, timeoutInterval: 5)
                        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
                        let cookies = await webView.configuration.websiteDataStore.httpCookieStore.allCookies()
                        if let account = cookies.first(where: {
                            $0.name == "LocalLabTripSession" && $0.domain == "127.0.0.1" && $0.path == "/api/conversations/trip-source"
                        }) {
                            request.setValue(account.value, forHTTPHeaderField: "X-Local-Lab-Session")
                        }
                        guard let (data, response) = try? await URLSession.shared.data(for: request),
                              (response as? HTTPURLResponse)?.statusCode == 200,
                              let decision = try? JSONDecoder().decode([String:Bool].self, from: data),
                              decision["allowed"] == true else { return }
                        NSWorkspace.shared.open(url)
                    }
                }
                return
            }
            guard navigationAction.targetFrame?.isMainFrame != false,
                  TrustedNavigation.allows(navigationAction.request.url) else {
                decisionHandler(.cancel); return
            }
            decisionHandler(.allow)
        }

        func sharingServicePicker(_ sharingServicePicker: NSSharingServicePicker, didChoose service: NSSharingService?) {
            // The user's visible picker choice is the only way to invoke a
            // service. Cancellation invokes this delegate with nil as well.
            if sharingPicker === sharingServicePicker { sharingPicker = nil }
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = archiveDownloads
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationResponse: WKNavigationResponse,
            decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
        ) {
            decisionHandler(TrustedNavigation.allows(navigationResponse.response.url) ? .allow : .cancel)
        }

        func webView(
            _ webView: WKWebView,
            runOpenPanelWith parameters: WKOpenPanelParameters,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping ([URL]?) -> Void
        ) {
            guard TrustedNavigation.allows(frame.request.url) else { completionHandler(nil); return }
            let panel = NSOpenPanel()
            panel.canChooseDirectories = false
            panel.canChooseFiles = true
            panel.allowsMultipleSelection = parameters.allowsMultipleSelection
            panel.allowedContentTypes = [.commaSeparatedText, .plainText, .pdf, .image, WorkspaceArchiveDownload.fileType]
            panel.begin { response in completionHandler(response == .OK ? panel.urls : nil) }
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? { nil }
    }
}
