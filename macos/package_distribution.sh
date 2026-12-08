#!/usr/bin/env bash
# Only a Developer ID signed and notarized app is placed in the output directory.
set -euo pipefail
umask 077

die(){ printf '%s\n' "$*" >&2; exit 1; }
[ "$#" -ge 2 ] && [ "$#" -le 3 ] || die 'Usage: package_distribution.sh COMMIT /absolute/new/output [PINNED_NODE_ARCHIVE]'
commit=$1
output=$2
node_archive=${3:-}
[[ "$commit" =~ ^[a-f0-9]{40}$ ]] || die 'Expected exact 40-character source commit.'
[[ "$output" = /* && ! -e "$output" && ! -L "$output" ]] || die 'Expected a new absolute output directory.'
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || die 'Distribution requires Apple Silicon macOS.'
identity=${LOCAL_LAB_DEVELOPER_ID_SHA1:-}
profile=${LOCAL_LAB_NOTARY_PROFILE:-}
[[ "$identity" =~ ^[0-9A-F]{40}$ ]] || die 'Set LOCAL_LAB_DEVELOPER_ID_SHA1 to an installed Developer ID Application identity hash.'
[ -n "$profile" ] || die 'Set LOCAL_LAB_NOTARY_PROFILE to an existing notarytool Keychain profile.'
/usr/bin/security find-identity -p codesigning -v |
  /usr/bin/awk -v id="$identity" '$2 == id && /"Developer ID Application:/ { found=1 } END { exit !found }' ||
  die 'That Developer ID Application identity is not available for signing.'
[ -z "${LOCAL_LAB_GOOGLE_CLIENT_ID:-}" ] || die 'The first distribution pilot must not configure Google OAuth.'
/usr/bin/xcrun --find notarytool >/dev/null
/usr/bin/xcrun --find stapler >/dev/null
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
stage=$(mktemp -d /private/tmp/local-lab-distribution.XXXXXX)
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM
"$root/macos/package_app.sh" "$commit" "$stage/build" "$node_archive"
app="$stage/build/Local Lab.app"
main="$app/Contents/MacOS/LocalLabMac"
helper="$app/Contents/Helpers/LocalLabProcessHelper"
[ -f "$main" ] && [ -f "$helper" ] || die 'Expected app and helper executables.'
# Keep the pilot allowlist explicit; a future embedded executable needs review.
while IFS= read -r -d '' candidate; do
  if /usr/bin/file -b "$candidate" | /usr/bin/grep -q 'Mach-O'; then
    case "$candidate" in "$main"|"$helper") ;; *) die "Unexpected nested code: ${candidate#"$app"/}" ;; esac
  fi
done < <(/usr/bin/find "$app" -type f -print0)
/usr/bin/codesign --force --timestamp --options runtime --sign "$identity" --identifier ai.locallab.mac.process-helper "$helper"
/usr/bin/codesign --force --timestamp --options runtime --sign "$identity" "$app"
/usr/bin/codesign --verify --strict "$helper"
/usr/bin/codesign --verify --deep --strict "$app"
/usr/bin/ditto -c -k --keepParent "$app" "$stage/submission.zip"
/usr/bin/xcrun notarytool submit "$stage/submission.zip" --keychain-profile "$profile" --wait --timeout 30m --output-format json > "$stage/result.json"
status=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).status' "$stage/result.json")
[ "$status" = Accepted ] || {
  /usr/bin/plutil -extract id raw -o - "$stage/result.json" >&2 || true
  die 'Apple did not accept notarization; no release created.'
}
/usr/bin/xcrun stapler staple "$app"
final="$stage/final"
mkdir "$final"
zip="$final/Local-Lab-Mac-App.zip"
/usr/bin/ditto -c -k --keepParent "$app" "$zip"
/usr/bin/ditto -x -k "$zip" "$stage/extracted"
extracted="$stage/extracted/Local Lab.app"
/usr/bin/codesign --verify --strict "$extracted/Contents/Helpers/LocalLabProcessHelper"
/usr/bin/codesign --verify --deep --strict "$extracted"
/usr/bin/xcrun stapler validate "$extracted"
/usr/sbin/spctl --assess --type execute --verbose=2 "$extracted"
node - "$stage/build/build-manifest.json" "$final/build-manifest.json" <<'JS'
const fs = require('node:fs');
const [input, output] = process.argv.slice(2);
const manifest = JSON.parse(fs.readFileSync(input, 'utf8'));
fs.writeFileSync(output, JSON.stringify({ ...manifest, signing: 'Developer ID Application', notarized: true }, null, 2) + '\n');
JS
(cd "$final" && shasum -a 256 Local-Lab-Mac-App.zip build-manifest.json > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
mkdir "$output" || die 'Output path is no longer available.'
/usr/bin/ditto "$final" "$output"
printf 'Verified signed and notarized release for %s: %s\n' "$commit" "$output"
