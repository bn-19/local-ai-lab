import Foundation

public enum TrustedNavigation {
    public static var port: Int? { try? RuntimePorts.live().api }
    public static var origin: URL { port.map { URL(string: "http://127.0.0.1:\($0)")! } ?? URL(string: "about:blank")! }
    public static var app: URL { port.map { URL(string: "http://127.0.0.1:\($0)/app/")! } ?? URL(string: "about:blank")! }

    public static func isResearchSource(_ url: URL?) -> Bool {
        guard let url, url.scheme == "https", url.user == nil, url.password == nil,
              url.port == nil, let host = url.host else { return false }
        let tripPages: [String: Set<String>] = [
            "www.nga.gov": ["/visit", "/about-us/our-campus"],
            "gardens.si.edu": ["/gardens/haupt-garden"],
            "asia.si.edu": ["/visit"],
            "americanart.si.edu": ["/visit/saam"],
            "npg.si.edu": ["/visit/getting-here"],
            "www.si.edu": ["/museums/hirshhorn-museum-and-sculpture-garden"],
            "hirshhorn.si.edu": ["/exhibitions/sculpture-garden-plaza"]
        ]
        let visitorPath = url.path.hasSuffix("/") ? String(url.path.dropLast()) : url.path
        if tripPages[host]?.contains(visitorPath) == true && url.query == nil { return true }
        if host == "www.nasa.gov" { return true }
        return host == "en.wikipedia.org" && url.path == "/w/index.php"
            && URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains {
                $0.name == "oldid" && Int($0.value ?? "") != nil
            } == true
    }

    public static func allows(_ url: URL?) -> Bool {
        guard let url,
              url.scheme == "http",
              url.host == "127.0.0.1",
              url.user == nil, url.password == nil,
              let expected = port, url.port == expected else { return false }
        let path = url.path
        return path == "/app" || path == "/app/" || path.hasPrefix("/app/")
    }
}
