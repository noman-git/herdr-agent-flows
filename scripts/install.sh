#!/bin/sh
# Install or update the Agent Flows mod: copies mods/agent-flows into Herdr's mods folder. It replaces an Agent Flows
# that is there, and stops when the folder holds another mod.
#
#   scripts/install.sh
# Environment:
#   HERDR_APP_HOME   Herdr's folder (default: ~/.config/herdr-app)
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
app_home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
mod_dir=$app_home/mods/agent-flows

if [ -e "$mod_dir" ] || [ -L "$mod_dir" ]; then
  title=$(perl -MJSON::PP -e 'open my $f, "<", $ARGV[0] or exit 1; local $/; my $d = decode_json(<$f>); print ref($d) eq "HASH" ? ($d->{title} // "") : ""' -- "$mod_dir/mod.json" 2>/dev/null) || title=
  if [ "$title" != "Agent Flows" ]; then
    printf 'agent-flows: %s holds another mod, so nothing was changed.\n' "$mod_dir" >&2
    printf 'Copy mods/agent-flows to another folder name in %s; see "Rename the mod" in README.md.\n' "$app_home/mods" >&2
    exit 1
  fi
fi

mkdir -p "$app_home/mods"
rm -rf "$mod_dir"
cp -R "$here/mods/agent-flows" "$mod_dir"
printf 'agent-flows: installed in %s\n' "$mod_dir"
