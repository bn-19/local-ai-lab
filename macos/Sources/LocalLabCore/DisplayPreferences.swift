/// WebKit does not report the macOS "Reduce transparency" setting to CSS, so the
/// native host marks the workspace document and the stylesheet switches to opaque
/// surfaces. The script carries only a fixed boolean, never page or user data.
public enum DisplayPreferences {
    public static let reduceTransparencyAttribute = "data-reduce-transparency"

    public static func reduceTransparencyScript(_ reduce: Bool) -> String {
        "document.documentElement?.toggleAttribute('\(reduceTransparencyAttribute)', \(reduce ? "true" : "false"));"
    }
}
