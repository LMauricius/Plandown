#!/bin/sh
# Installs the Plandown Claude skills (skills/*) into a Claude skills folder.
# Usage: install-skills.sh [target]  (default: the user's skills folder; pass <project>/.claude/skills for one project)
set -eu
cd "$(dirname "$0")/.."
target=${1:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills}

mkdir -p "$target"
for skill in skills/*/; do
  name=$(basename "$skill")
  # Replace the whole folder so files dropped from a skill don't linger from an older install.
  rm -rf "${target:?}/$name"
  cp -r "$skill" "$target/$name"
  echo "installed $name -> $target/$name"
done
