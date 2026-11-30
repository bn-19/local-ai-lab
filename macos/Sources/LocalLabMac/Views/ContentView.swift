import SwiftUI

struct ContentView: View {
    @Bindable var runtime: RuntimeController

    var body: some View {
        Group {
            switch runtime.phase {
            case .inspecting:
                setup("Preparing Local Lab", "magnifyingglass", busy: true)
            case .needsInstall:
                SetupView(
                    title: "Set up Local Lab on this Mac",
                    detail: "Local Lab will install its workspace and the software that runs models on this Mac. Next, you’ll choose a model and see its download size before approving it.",
                    symbol: "internaldrive",
                    primaryTitle: "Install Runtime",
                    primaryAction: { Task { await runtime.installRuntime() } },
                    secondaryTitle: nil, secondaryAction: nil, busy: false
                )
            case .needsUpdate:
                SetupView(
                    title: "Update your local workspace",
                    detail: "Install the source bundled with this app. Saved tasks, private files and model weights are preserved; previous source is retained for recovery. No cloud account is needed. Dependency changes require a separate installation.",
                    symbol: "arrow.triangle.2.circlepath",
                    primaryTitle: "Update Local Runtime",
                    primaryAction: { Task { await runtime.updateRuntime() } },
                    secondaryTitle: nil, secondaryAction: nil, busy: false
                )
            case .installing:
                setup("Installing local components", "arrow.down.circle", busy: true, cancel: true)
            case .starting:
                setup("Starting your local workspace", "bolt.horizontal.circle", busy: true, cancel: true)
            case .ready:
                if let session = runtime.webSession {
                    LocalWorkspaceView(session: session).id(session.id)
                } else { setup("Pairing securely", "lock", busy: true) }
            case .stopped:
                SetupView(
                    title: "Local Lab is stopped",
                    detail: runtime.statusDetail,
                    symbol: "stop.circle",
                    primaryTitle: "Start Local Lab",
                    primaryAction: { Task { await runtime.startRuntime() } },
                    secondaryTitle: nil, secondaryAction: nil, busy: false
                )
            case .stopping:
                setup("Stopping local services", "stop.circle", busy: true)
            case let .failed(message):
                SetupView(
                    title: "Local Lab needs attention",
                    detail: message,
                    symbol: "exclamationmark.triangle",
                    primaryTitle: "Retry",
                    primaryAction: { Task { await runtime.retry() } },
                    secondaryTitle: nil, secondaryAction: nil, busy: false
                )
            }
        }
        .frame(minWidth: 960, minHeight: 680)
        .task { await runtime.prepare() }
        .toolbar {
            if case .ready = runtime.phase {
                Button("Stop Local Services", systemImage: "stop.fill") { Task { await runtime.stopRuntime() } }
            }
        }
    }

    private func setup(_ title: String, _ symbol: String, busy: Bool, cancel: Bool = false) -> some View {
        SetupView(
            title: title,
            detail: runtime.statusDetail,
            symbol: symbol,
            primaryTitle: nil, primaryAction: nil,
            secondaryTitle: cancel ? "Cancel" : nil,
            secondaryAction: cancel ? { Task { await runtime.cancelCurrentOperation() } } : nil,
            busy: busy
        )
    }
}
