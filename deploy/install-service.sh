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

kokoro_dir="${XDG_DATA_HOME:-$HOME/.local/share}/tuneamp/voices/kokoro"
if [[ ! -f "$kokoro_dir/kokoro-v1.0.onnx" || ! -f "$kokoro_dir/voices-v1.0.bin" ]]; then
    mkdir -p "$kokoro_dir"
    if [[ ! -f "$kokoro_dir/kokoro-v1.0.onnx" ]]; then
        curl -fsSL -o "$kokoro_dir/kokoro-v1.0.onnx.tmp" \
            https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx \
            && mv "$kokoro_dir/kokoro-v1.0.onnx.tmp" "$kokoro_dir/kokoro-v1.0.onnx" \
            || rm -f "$kokoro_dir/kokoro-v1.0.onnx.tmp"
    fi
    if [[ ! -f "$kokoro_dir/voices-v1.0.bin" ]]; then
        curl -fsSL -o "$kokoro_dir/voices-v1.0.bin.tmp" \
            https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin \
            && mv "$kokoro_dir/voices-v1.0.bin.tmp" "$kokoro_dir/voices-v1.0.bin" \
            || rm -f "$kokoro_dir/voices-v1.0.bin.tmp"
    fi
fi

auth_dir="$HOME/.config/tuneamp"
auth_env="$auth_dir/auth.env"
if [[ ! -e $auth_env && ! -L $auth_env ]]; then
    (
        install -d -m 700 -- "$auth_dir"
        auth_tmp=$(mktemp -- "$auth_dir/.auth.env.XXXXXX")
        trap 'rm -f -- "$auth_tmp"' EXIT
        password=$(od -An -N18 -tx1 /dev/urandom | tr -d '[:space:]')
        printf 'TUNEAMP_PASSWORD=%s\n' "$password" > "$auth_tmp"
        chmod 600 -- "$auth_tmp"
        # Publish only the complete file and preserve one created by another run.
        ln -T -- "$auth_tmp" "$auth_env" || [[ -f $auth_env ]]
    )
fi

loginctl enable-linger "$(id -un)"

unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/tuneamp.service"
install -Dm644 deploy/tuneamp.service "$unit"
systemctl --user daemon-reload
systemctl --user enable tuneamp.service
systemctl --user restart tuneamp.service
