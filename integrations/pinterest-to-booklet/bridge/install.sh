#!/bin/sh
# Installs the Booklet bridge and registers it with Firefox as a native-messaging host.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
dest="${XDG_DATA_HOME:-$HOME/.local/share}/booklet-bridge"
mkdir -p "$dest"
install -m 0755 "$here/booklet_bridge.py" "$dest/booklet_bridge.py"
# Where to find the app, so the bridge can start it when it isn't running.
printf '{ "launcher": "%s" }\n' "$repo/bin/booklet" > "$dest/config.json"

manifest='{
  "name": "booklet_bridge",
  "description": "Adds images from the Pinterest to Booklet extension to the Booklet Builder moodboard",
  "path": "'"$dest/booklet_bridge.py"'",
  "type": "stdio",
  "allowed_extensions": ["pinterest-to-booklet@local"]
}'

# Firefox reads ~/.mozilla, or ~/.config/mozilla when it uses the XDG layout; register in both.
for dir in "$HOME/.mozilla/native-messaging-hosts" "${XDG_CONFIG_HOME:-$HOME/.config}/mozilla/native-messaging-hosts"; do
  mkdir -p "$dir"
  printf '%s\n' "$manifest" > "$dir/booklet_bridge.json"
  echo "registered $dir/booklet_bridge.json"
done
echo "bridge installed at $dest/booklet_bridge.py (launcher: $repo/bin/booklet)"
