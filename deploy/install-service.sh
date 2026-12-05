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

download_verified_file() {
    local url=$1
    local dest=$2
    local expected_sha256=$3
    local dest_dir
    dest_dir=$(dirname -- "$dest")

    if [[ -s $dest ]] && printf '%s  %s\n' "$expected_sha256" "$dest" | sha256sum -c --status -; then
        return 0
    fi

    mkdir -p -- "$dest_dir"
    (
        local tmp
        tmp=$(mktemp -- "$dest_dir/.$(basename -- "$dest").XXXXXX")
        trap 'rm -f -- "$tmp"' EXIT
        if curl -fsSL -o "$tmp" "$url" \
            && [[ -s $tmp ]] \
            && printf '%s  %s\n' "$expected_sha256" "$tmp" | sha256sum -c --status -; then
            mv -f -- "$tmp" "$dest"
        else
            printf 'Warning: failed to download or verify %s\n' "$dest" >&2
        fi
    )
}

kokoro_dir="${XDG_DATA_HOME:-$HOME/.local/share}/tuneamp/voices/kokoro"
download_verified_file \
    "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx" \
    "$kokoro_dir/kokoro-v1.0.onnx" \
    "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5"
download_verified_file \
    "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin" \
    "$kokoro_dir/voices-v1.0.bin" \
    "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d"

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
