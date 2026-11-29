#!/bin/sh
# Links every skill in skill/ into Claude Code and GitHub Copilot CLI personal skills, so edits here apply at once.
set -e
root="$(cd "$(dirname "$0")/../skill" && pwd)"
for src in "$root"/*/; do
  src="${src%/}"; name="$(basename "$src")"
  for dir in "$HOME/.claude/skills" "$HOME/.copilot/skills"; do
    mkdir -p "$dir"
    ln -sfn "$src" "$dir/$name"
    echo "$dir/$name -> $src"
  done
done
