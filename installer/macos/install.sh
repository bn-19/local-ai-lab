#!/bin/bash
set -euo pipefail
umask 077
script_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
. "$script_dir/common.sh"
bundle=$(cd "$script_dir/../.." && pwd -P)
destination="$HOME/Applications/Local Lab"
prepare_chat=false
chat_pack=''
while [ "$#" -gt 0 ]; do case "$1" in --dest) [ "$#" -ge 2 ] || fail 'Use --dest /absolute/path'; destination=$2; shift 2;; --no-launch) shift;; --prepare-chat) prepare_chat=true; shift;; --chat-pack) [ "$#" -ge 2 ] && [[ "$2" = /* ]] || fail 'Choose an absolute chat pack directory'; chat_pack=$2; prepare_chat=true; shift 2;; *) fail 'Usage: Install.command [--dest /absolute/new/path] [--no-launch] [--prepare-chat | --chat-pack /absolute/folder]';; esac; done
require_tools uname sw_vers curl tar shasum plutil mktemp mkdir mv cp chmod awk basename dirname rm
check_platform
case "$destination" in /*) ;; *) fail 'Destination must be absolute';; esac
[ ! -e "$destination" ] && [ ! -L "$destination" ] || fail 'Destination already exists. Nothing overwritten. Use its Start.command, or choose a new empty location.'
leaf=$(basename "$destination"); case "$leaf" in ''|.|..) fail 'Invalid destination';; esac
mkdir -p -- "$(dirname "$destination")"
parent=$(cd -- "$(dirname "$destination")" && pwd -P)
destination="$parent/$leaf"
[ ! -e "$destination" ] && [ ! -L "$destination" ] || fail 'Destination already exists'
manifest="$bundle/release-manifest.json"; pins="$bundle/installer/runtime-pins.json"
[ -f "$manifest" ] && [ -f "$pins" ] && [ -f "$bundle/source.tar.gz" ] || fail 'Use the complete GitHub release ZIP, not an individual command file.'
[ "$(json_value "$manifest" schemaVersion)" = 1 ] || fail 'Unsupported installer manifest'
commit=$(json_value "$manifest" source.commit); [[ "$commit" =~ ^[a-f0-9]{40}$ ]] || fail 'Invalid source commit'
check_hash "$bundle/source.tar.gz" "$(json_value "$manifest" source.sha256)"
check_layout "$bundle/source.tar.gz" source
stage=$(mktemp -d "$parent/.local-lab-install.XXXXXX")
ollama_pid=''
chat_pid=''
pause_chat(){
 if [ -n "$chat_pid" ]; then
  if jobs -pr | grep -Fxq "$chat_pid"; then kill -TERM "$chat_pid" 2>/dev/null || true; fi
  wait "$chat_pid" || true
  chat_pid=''
 fi
}
cleanup(){
 pause_chat
 if [ -n "$ollama_pid" ]; then
  if jobs -pr | grep -Fxq "$ollama_pid"; then kill "$ollama_pid" 2>/dev/null || true; fi
  wait "$ollama_pid" 2>/dev/null || true
 fi
 rm -rf -- "$stage"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
app="$stage/$leaf"; mkdir -p "$app"
tar -xzf "$bundle/source.tar.gz" -C "$app" --strip-components 1
[ -f "$app/package-lock.json" ] && [ -f "$app/web/package-lock.json" ] && [ -f "$app/server.mjs" ] || fail 'Source archive missing required application files'
mkdir -p "$app/.local-lab/runtime" "$app/.local-lab/installer"
curl_options=(--fail --location --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 2 --connect-timeout 20 --max-time 600)
ollama_url=$(json_value "$pins" ollama.url)
check_download_url "$ollama_url"
echo 'Downloading the pinned project-owned Ollama runtime (no model weights)...'
curl "${curl_options[@]}" --output "$stage/ollama.tgz" "$ollama_url" &
ollama_pid=$!
node_bin=''; npm_bin=''
if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
 candidate=$(command -v node)
 if "$candidate" -e 'if(process.platform!=="darwin"||process.arch!=="arm64"||Number(process.versions.node.split(".")[0])<22)process.exit(1)' 2>/dev/null; then node_bin=$candidate; npm_bin=$(command -v npm); fi
fi
if [ -z "$node_bin" ]; then
 node_archive="$bundle/node-runtime.tar.gz"
 if [ -e "$node_archive" ] || [ -L "$node_archive" ]; then
  [ -f "$node_archive" ] && [ ! -L "$node_archive" ] || fail 'Bundled Node archive must be a regular file'
  echo 'Installing the pinned Node runtime included with this Mac app...'
 else
  # The separate command-line installer ships without a Node archive.
  echo 'Downloading the pinned official Node runtime into this installation...'
  node_url=$(json_value "$pins" node.url)
  check_download_url "$node_url"
  node_archive="$stage/node.tar.gz"
  curl "${curl_options[@]}" --output "$node_archive" "$node_url"
 fi
 check_hash "$node_archive" "$(json_value "$pins" node.sha256)"
 check_layout "$node_archive" node
 mkdir -p "$app/.local-lab/runtime/node"
 tar -xzf "$node_archive" -C "$app/.local-lab/runtime/node" --strip-components 1
 node_bin="$app/.local-lab/runtime/node/bin/node"; npm_bin="$app/.local-lab/runtime/node/bin/npm"
 [ -x "$node_bin" ] && [ -x "$npm_bin" ] || fail 'Node archive layout is unsupported'
fi
export PATH="$(dirname "$node_bin"):$PATH"
cd "$app"
if [ -n "$chat_pack" ]; then
 echo 'Verifying the included chat model and runner...'
 "$node_bin" installer/chat-pack.mjs install "$chat_pack" "$app/.local-lab"
elif [ "$prepare_chat" = true ]; then
 echo 'Checking whether this Mac can prepare the optional Qwen3 4B chat model...'
 "$node_bin" installer/prefetch-chat.mjs &
 chat_pid=$!
fi
"$npm_bin" ci --no-audit --no-fund
# The web build uses Node built-ins. Its development dependencies are for DOM tests.
VERCEL_GIT_COMMIT_SHA="$commit" "$npm_bin" --prefix web run build
wait "$ollama_pid"
ollama_pid=''
check_hash "$stage/ollama.tgz" "$(json_value "$pins" ollama.sha256)"
check_layout "$stage/ollama.tgz" ollama
# Preserve every runtime library, MLX variant, notice and license from the verified archive.
tar -xzf "$stage/ollama.tgz" -C "$app/.local-lab/runtime"
[ -x "$app/.local-lab/runtime/ollama" ] && [ -x "$app/.local-lab/runtime/llama-server" ] || fail 'Ollama archive layout is unsupported'
cp "$bundle/Start.command" "$bundle/Stop.command" "$app/"
chmod 700 "$app/Start.command" "$app/Stop.command"
cp "$manifest" "$app/.local-lab/installer/release-manifest.json"
case "$node_bin" in "$app"/*) printf '%s\n' "$destination/${node_bin#"$app/"}" > "$app/.local-lab/installer/node-path";; *) printf '%s\n' "$node_bin" > "$app/.local-lab/installer/node-path";; esac
[ ! -e "$destination" ] && [ ! -L "$destination" ] || fail 'Destination appeared during installation; nothing overwritten'
# Target the parent: -n prevents replacing an existing same-name destination.
pause_chat
mv -n -- "$app" "$parent/"
[ ! -e "$app" ] || fail 'Destination appeared during installation; nothing overwritten'
echo "Installed Local Lab source $commit at: $destination"
if [ "$prepare_chat" = true ]; then
 echo 'Open the local workspace to finish chat setup or review a model in Welcome.'
else
 echo 'No services, cloud workspace, model downloads or browser were started.'
fi
echo 'Double-click Start.command there. Keep its Terminal open while using Local Lab.'
