#!/usr/bin/env bash
set -euo pipefail
umask 077

commit=${1:-}
output=${2:-}
node_input=${3:-}
chat_cache=${4:-}
[ "$#" -le 4 ] || { echo 'usage: package_app.sh COMMIT OUTPUT [LOCAL_NODE_ARCHIVE [PUBLIC_MODEL_CACHE]]' >&2; exit 64; }
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
case "$commit" in [a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9][a-f0-9]) ;; *) echo 'usage: package_app.sh EXACT_40_CHARACTER_COMMIT /absolute/new/output' >&2; exit 64;; esac
case "$output" in /*) ;; *) echo 'Output must be an absolute path' >&2; exit 64;; esac
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || { echo 'Packaging requires native Apple Silicon macOS' >&2; exit 1; }
for tool in git node swift tar ditto codesign shasum; do command -v "$tool" >/dev/null || { echo "Missing packaging tool: $tool" >&2; exit 1; }; done
git -C "$root" cat-file -e "$commit^{commit}"

mkdir -p "$output"
app="$output/Local Lab.app"
zip="$output/Local-Lab-Mac-App.zip"
manifest="$output/build-manifest.json"
checksums="$output/SHA256SUMS"
for path in "$app" "$zip" "$manifest" "$checksums"; do [ ! -e "$path" ] || { echo "Refusing existing output: $path" >&2; exit 1; }; done
model_zip="$output/Local-Lab-Mac-with-Chat.zip"
if [ -n "$chat_cache" ]; then
  [[ "$chat_cache" = /* ]] && [ -d "$chat_cache" ] && [ ! -e "$model_zip" ] || { echo 'Expected an absolute model cache and a new pack destination.' >&2; exit 1; }
fi

stage=$(mktemp -d /private/tmp/local-lab-macos.XXXXXX)
cleanup(){ rm -rf -- "$stage"; }
trap cleanup EXIT INT TERM HUP
mkdir -p "$stage/repo"
git -C "$root" archive "$commit" macos | tar -x -C "$stage/repo"
git -C "$root" show "$commit:installer/package.mjs" > "$stage/package.mjs"
(cd "$root" && node "$stage/package.mjs" "$commit" "$stage/bootstrap-package")
bootstrap="$stage/repo/macos/Sources/LocalLabMac/Resources/Bootstrap"
mkdir -p "$bootstrap"
cp -R "$stage/bootstrap-package/Local-Lab-Mac-Installer/." "$bootstrap/"

# Include the official distribution (and its licenses) in the signed Mac app.
# The small standalone command-line installer continues to fetch Node on demand.
. "$bootstrap/installer/macos/common.sh"
pins="$bootstrap/installer/runtime-pins.json"
node_version=$(json_value "$pins" node.version)
node_sha=$(json_value "$pins" node.sha256)
node_archive="$bootstrap/node-runtime.tar.gz"
if [ -n "$node_input" ]; then
  [ -f "$node_input" ] && [ ! -L "$node_input" ] || fail 'Expected a regular Node archive'
  cp -- "$node_input" "$node_archive"
else
  node_url=$(json_value "$pins" node.url)
  [[ "$node_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Invalid pinned Node version'
  [ "$node_url" = "https://nodejs.org/dist/v$node_version/node-v$node_version-darwin-arm64.tar.gz" ] || fail 'Unexpected Node download source'
  curl --fail --location --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 2 --connect-timeout 20 --max-time 600 --output "$node_archive" "$node_url"
fi
check_hash "$node_archive" "$node_sha"
check_layout "$node_archive" node
node_bytes=$(/usr/bin/stat -f %z "$node_archive")

swift build --package-path "$stage/repo/macos" --scratch-path "$stage/build" -c release --arch arm64
bin=$(swift build --package-path "$stage/repo/macos" --scratch-path "$stage/build" -c release --arch arm64 --show-bin-path)
staged_app="$stage/Local Lab.app"
contents="$staged_app/Contents"
mkdir -p "$contents/MacOS" "$contents/Helpers" "$contents/Resources"
cp "$bin/LocalLabMac" "$contents/MacOS/LocalLabMac"
cp "$bin/LocalLabProcessHelper" "$contents/Helpers/LocalLabProcessHelper"
chmod 700 "$contents/MacOS/LocalLabMac" "$contents/Helpers/LocalLabProcessHelper"
resource_bundle=$(find "$bin" -maxdepth 1 -type d -name 'LocalLabMac_LocalLabMac.bundle' -print -quit)
[ -n "$resource_bundle" ] || { echo 'Swift resource bundle not found' >&2; exit 1; }
cp -R "$resource_bundle" "$contents/Resources/"
version=$(git -C "$root" show "$commit:package.json" | node -e 'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>process.stdout.write(JSON.parse(s).version))')
cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>LocalLabMac</string>
<key>CFBundleIdentifier</key><string>ai.locallab.mac</string>
<key>CFBundleName</key><string>Local Lab</string>
<key>CFBundleDisplayName</key><string>Local Lab</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
<key>NSPrincipalClass</key><string>NSApplication</string>
<key>UTExportedTypeDeclarations</key><array><dict>
<key>UTTypeIdentifier</key><string>ai.locallab.encrypted-workspace</string>
<key>UTTypeDescription</key><string>Encrypted Local Lab workspace</string>
<key>UTTypeConformsTo</key><array><string>public.data</string></array>
<key>UTTypeTagSpecification</key><dict>
<key>public.filename-extension</key><array><string>locallab</string></array>
<key>public.mime-type</key><string>application/vnd.local-lab.workspace</string>
</dict></dict></array>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
if [ -n "${LOCAL_LAB_GOOGLE_CLIENT_ID:-}" ]; then
  [[ "$LOCAL_LAB_GOOGLE_CLIENT_ID" =~ ^[0-9]+(-[a-zA-Z0-9-]+)?\.apps\.googleusercontent\.com$ ]] || fail 'Expected a Google Desktop OAuth client ID'
  /usr/bin/plutil -insert LocalLabGoogleClientID -string "$LOCAL_LAB_GOOGLE_CLIENT_ID" "$contents/Info.plist"
fi
/usr/bin/plutil -lint "$contents/Info.plist"
/usr/bin/codesign --force --deep --sign - "$staged_app"
/usr/bin/codesign --verify --deep --strict "$staged_app"
/usr/bin/ditto --norsrc --noextattr "$staged_app" "$app"
/usr/bin/codesign --verify --deep --strict "$app"
(cd "$stage" && /usr/bin/ditto --norsrc --noextattr -c -k --keepParent "Local Lab.app" "$zip")
cat > "$manifest" <<JSON
{
  "schemaVersion": 1,
  "sourceCommit": "$commit",
  "version": "$version",
  "platform": "darwin-arm64",
  "minimumMacOS": "14.0",
  "signing": "ad-hoc",
  "notarized": false,
  "bundledNode": {"version": "$node_version", "archiveSHA256": "$node_sha", "archiveBytes": $node_bytes},
  "modelsBundled": false
}
JSON
zip_sha=$(shasum -a 256 "$zip"); zip_sha=${zip_sha%% *}
manifest_sha=$(shasum -a 256 "$manifest"); manifest_sha=${manifest_sha%% *}
printf '%s  %s\n%s  %s\n' "$zip_sha" "$(basename "$zip")" "$manifest_sha" "$(basename "$manifest")" > "$checksums"
if [ -n "$chat_cache" ]; then
  # Keep the installed app small. The optional ZIP carries a separate pack
  # that the user can discard after installation and manage in Account & storage.
  pack_source="$stage/pack-source"
  pack_folder="$stage/model-ready"
  mkdir -p "$pack_source" "$pack_folder"
  tar -xzf "$bootstrap/source.tar.gz" -C "$pack_source" --strip-components 1
  (cd "$pack_source" && node installer/chat-pack.mjs export "$chat_cache" "$pack_folder/Local Lab Chat Pack")
  /usr/bin/ditto --norsrc --noextattr "$staged_app" "$pack_folder/Local Lab.app"
  /usr/bin/codesign --verify --deep --strict "$pack_folder/Local Lab.app"
  /usr/bin/ditto --norsrc --noextattr -c -k --zlibCompressionLevel 0 "$pack_folder" "$model_zip"
  model_sha=$(shasum -a 256 "$model_zip"); model_sha=${model_sha%% *}
  printf '%s  %s\n' "$model_sha" "$(basename "$model_zip")" >> "$checksums"
fi
printf 'App: %s\nZIP: %s\nSource commit: %s\nSigning: ad-hoc (not notarized)\n' "$app" "$zip" "$commit"
