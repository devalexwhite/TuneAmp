#!/usr/bin/env bash
set -euo pipefail

project=/home/aaw/Projects/TuneAmp
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
if [[ $source_dir != "$project" ]]; then
    printf 'Run this script from the checkout at %s.\n' "$project" >&2
    exit 1
fi

cd "$project"
uv sync --locked
cargo build --locked --release
loginctl enable-linger "$(id -un)"

unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/tuneamp.service"
install -Dm644 deploy/tuneamp.service "$unit"
systemctl --user daemon-reload
systemctl --user enable tuneamp.service
systemctl --user restart tuneamp.service
