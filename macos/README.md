# Standalone Mac app

This SwiftPM package builds the native Apple Silicon Local Lab host. Its SwiftUI setup window installs the packaged app source, locked npm dependencies, Node when needed, and the pinned Ollama runtime under `~/Library/Application Support/Local Lab/Runtime`. In the development build, **Install & Prepare Chat** starts the Qwen3 4B download during installation if this Mac passes the setup checks. If preparation is skipped, Welcome lets you review model setup. **Install Runtime Only** defers model selection until the workspace opens.

The app starts its existing launcher in local-only mode without a Terminal window or cloud account. Relay is an optional command-line integration; existing credentials do not enable it. That launcher remains the owner of the Terse Device queue, Ollama, and the local backend. The native process helper places bootstrap and launcher leaders in app-owned process groups; cancellation and shutdown are bounded and fail closed. Private logs and any diagnostic-only cleanup record are mode 0600 in `~/Library/Application Support/Local Lab/Host Logs`.

The WKWebView navigates only to `http://127.0.0.1:4173/app` and its subpaths. A document-start listener waits for the exact packaged frontend's ready event before submitting the private token to the existing pairing form. The token is never placed in a URL, clipboard, native log, or persistent web store. File uploads use a native open panel. There is no JavaScript-to-native command bridge.

[Native CSV, model-download and restart acceptance evidence](../docs/MAC_APP_ACCEPTANCE.md).

## Install or update v0.7.0.0

[Download Local-Lab-Mac-App.zip](https://github.com/bn-19/local-ai-lab/releases/download/v0.7.0.0/Local-Lab-Mac-App.zip), extract it and move **Local Lab.app** to Applications. Requires Apple Silicon and macOS 14+. It is ad-hoc signed and **not notarized**; review its origin before using macOS's per-app approval flow. Do not disable Gatekeeper globally. The quarantined-download flow and a second physical Mac remain untested.

1. On first launch select **Install Runtime**. This downloads verified runtime components and locked dependencies, but no model weights. No cloud account is required.
2. For an existing runtime, select **Update Local Runtime**. The source-only updater preserves `.local-lab`, `.durable-actors` and installed dependencies, retains previous source/unknown root files, and rolls back on errors or cancellation. It refuses dependency/runtime changes and concurrent startup. Version-only metadata changes are supported.
3. The app starts and pairs automatically. Follow [the CSV walkthrough](../README.md#2-upload-any-supported-csv), approve the model's separate download and select **Run task**.
4. Reopen a result from **Saved tasks**, then use **Quit Local Lab**. No Terminal or hosted page is required.

[Local-first setup, optional Relay, measured results and recovery boundaries](../docs/LOCAL_FIRST.md). Source backups are not complete copies of private data; mutable directories remain in the active runtime. Do not delete retained folders after a force kill/power loss during an update. A stale transition lock is not proof its owner is dead: inspect the original app/session or restart the Mac, then recover manually. No updater steals a lock or kills a process by saved PID. Do not run another installation on the same local ports.

## Build and test

The [Mac build workflow](../.github/workflows/mac-build.yml) compiles the three Swift executables and runs the headless checks with the built process helper on a GitHub-hosted Apple Silicon runner. It runs for Swift package and native source changes, and is available under **Actions → Mac build** for manual runs. GUI and WKWebView behavior, installer packaging and signing, and local model inference require separate verification.

An optional fourth argument to `macos/package_app.sh` is an absolute cache directory containing the pinned public MLX model and the original Python and wheel archives. This also produces `Local-Lab-Mac-with-Chat.zip`. The packager copies and verifies an explicit list of public files. The app verifies them again at installation. The two downloads contain the same signed app.

```sh
swift build --package-path macos --product LocalLabMac
swift build --package-path macos --product LocalLabProcessHelper
swift build --package-path macos --product LocalLabHeadlessChecks
bin_dir=$(swift build --package-path macos --show-bin-path)
"$bin_dir/LocalLabHeadlessChecks" "$bin_dir/LocalLabProcessHelper"
npm run check
npm test
npm --prefix web test
```

Package a clean exact commit into a new `/private/tmp` output directory:

```sh
macos/package_app.sh "$(git rev-parse HEAD)" /private/tmp/local-lab-mac-candidate
```

The Mac package includes the pinned official Node archive. The packager can fetch it or accept its local path as an optional third argument. Packaging and installation both verify the archive against the release pin. On first launch, the app can install Node immediately while fetching Ollama. The standalone command-line installer fetches Node when needed.

### Optional Google sign-in

Create a **Desktop app** OAuth client for Local Lab in Google Cloud and configure the consent screen for your test users. Set `LOCAL_LAB_GOOGLE_CLIENT_ID` to its public client ID when running the packaging command. The packager writes the ID into the app before signing. A development launcher can also supply this variable at runtime. Builds without a client ID offer local account sign-in. [Google desktop OAuth setup](https://developers.google.com/identity/protocols/oauth2/native-app)

Sign in locally, open **Account & storage**, confirm the local password, and choose **Link Google account**. Google opens in the system browser. After signing out, **Sign in with Google** opens the linked local profile. Google receives a request for the OpenID identity scope. Local Lab keeps the verified Google subject associated with the profile on this Mac. Profile passwords also work offline. Unlinking Google is available from the same screen.

The companion verifies the ID token with the `jose` 6.3.0 verification library. The two required exports ship in `lib/vendor/google-jose.mjs` with their MIT license so existing runtimes can apply a source-only update. [Google token verification](https://developers.google.com/identity/sign-in/ios/backend-auth) · [jose source](https://github.com/panva/jose/tree/v6.3.0)

The output includes `Local Lab.app`, a downloadable ZIP, a build manifest, and checksums. The current package is ad-hoc signed for local testing and is not Developer ID signed or notarized. For a distribution build, use the separate `macos/package_distribution.sh COMMIT /absolute/new/output [PINNED_NODE_ARCHIVE]` after configuring an existing Developer ID Application identity (`LOCAL_LAB_DEVELOPER_ID_SHA1`) and notarytool Keychain profile (`LOCAL_LAB_NOTARY_PROFILE`). It signs the helper before the app, submits the signed ZIP, staples the accepted app, and validates the final extracted copy before writing release checksums. This path bundles no models and does not configure Google OAuth. Before publishing, also verify the downloaded ZIP opens normally on a fresh Apple Silicon Mac and that an existing workspace survives an upgrade.

`script/build_and_run.sh` is the project Run action. Its `--build-only` mode packages without launching a GUI, which is appropriate on a locked Mac. Verify the exact packaged app and its bundled runtime on an unlocked Mac for final acceptance.
