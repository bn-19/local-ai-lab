import Foundation

/// The URL carries only a selected answer identifier. Payload text is read from
/// the trusted main document after a user activates the corresponding link.
public enum ResponseSharing {
    public static let maximumTextLength = 100_000

    public static func turnID(from url: URL?) -> String? {
        guard let url, url.scheme == "local-lab-share", url.host == "response",
              url.user == nil, url.password == nil, url.port == nil,
              url.query == nil, url.fragment == nil else { return nil }
        let candidate = String(url.path.dropFirst())
        guard UUID(uuidString: candidate) != nil,
              candidate == candidate.lowercased(),
              url.absoluteString == "local-lab-share://response/" + candidate else { return nil }
        return candidate
    }

    public static func permitsRequest(url: URL?, sourceURL: URL?, currentURL: URL?, isMainFrame: Bool, isLinkActivation: Bool) -> Bool {
        isMainFrame && isLinkActivation && turnID(from: url) != nil &&
            TrustedNavigation.allows(sourceURL) && TrustedNavigation.allows(currentURL) && sourceURL == currentURL
    }

    public static func permitsText(_ text: String) -> Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.utf16.count <= maximumTextLength
    }

    /// A UUID is validated again before interpolation. innerText selects only
    /// displayed plain text; hidden descendants and unrelated turns stay out.
    public static func displayedTextScript(turnID: String) -> String? {
        guard let url = URL(string: "local-lab-share://response/" + turnID), self.turnID(from: url) == turnID else { return nil }
        return """
        (() => {
          const nodes = document.querySelectorAll('[data-share-response="\(turnID)"]');
          if (nodes.length !== 1) return null;
          const answer = nodes[0];
          if (!answer.isConnected || answer.closest('[hidden], [aria-hidden="true"]') || !answer.getClientRects().length) return null;
          if (typeof answer.checkVisibility === 'function' && !answer.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return null;
          const text = answer.innerText;
          return typeof text === 'string' && text.trim() && text.length <= \(maximumTextLength) ? text : null;
        })();
        """
    }
}
