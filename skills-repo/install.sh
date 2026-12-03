#!/bin/sh
# Links every skill in skill/ into the personal skills folder of each agent you have.
#   sh install.sh [--force]    --force replaces skills of the same name that come from elsewhere
set -e
root="$(cd "$(dirname "$0")" && pwd)"
force=; [ "$1" = "--force" ] && force=1
found=
for agent in .claude .copilot .codex .junie; do
  [ -d "$HOME/$agent" ] || continue
  found=1
  dir="$HOME/$agent/skills"
  mkdir -p "$dir"
  for src in "$root"/skill/*/; do
    src="${src%/}"; dst="$dir/$(basename "$src")"
    if [ -e "$dst" ] || [ -L "$dst" ]; then
      if [ "$(cd "$dst" 2>/dev/null && pwd -P)" != "$(cd "$src" && pwd -P)" ] && [ -z "$force" ]; then
        echo "kept   $dst (from elsewhere; --force replaces it)"; continue
      fi
      rm -rf "$dst"
    fi
    ln -s "$src" "$dst"
    echo "linked $dst -> $src"
  done
done
[ -n "$found" ] || echo "No agent folder found (~/.claude, ~/.copilot, ~/.codex, ~/.junie); install an agent first." >&2
