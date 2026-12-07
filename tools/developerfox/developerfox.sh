#!/usr/bin/env bash
# Usage: developerfox.sh build|run|install|uninstall. See README.md.
set -euo pipefail

self_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# The main checkout, also when this script runs from another worktree of it.
main_checkout=$(dirname "$(git -C "$self_dir" rev-parse --path-format=absolute --git-common-dir)")
build_worktree=${DEVELOPERFOX_BUILD_WORKTREE:-$(dirname "$main_checkout")/desertfox-worktrees/developerfox}
output_dir=${DEVELOPERFOX_DIR:-$HOME/.local/share/developerfox}
# web-ext watches this file, not the output folder, because the folder is swapped for a new one on each build.
reload_stamp="$output_dir.reload"
profiles_ini=${DEVELOPERFOX_PROFILES_INI:-}
state_dir=${XDG_STATE_HOME:-$HOME/.local/state}/developerfox
unit_dir=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
desktop_dir=${XDG_DATA_HOME:-$HOME/.local/share}/applications

fail() { echo "developerfox: $*" >&2; exit 1; }

# Firefox moved its profiles to ~/.config/mozilla on newer builds.
find_profiles_ini() {
    [ -n "$profiles_ini" ] && { echo "$profiles_ini"; return; }
    local candidate
    for candidate in "$HOME/.mozilla/firefox/profiles.ini" "${XDG_CONFIG_HOME:-$HOME/.config}/mozilla/firefox/profiles.ini"; do
        [ -f "$candidate" ] && { echo "$candidate"; return; }
    done
    fail "no profiles.ini under ~/.mozilla/firefox or ~/.config/mozilla/firefox."
}

# The profile Firefox opens by default: the Default= of the [Install...] section, else the profile marked Default=1.
default_profile_dir() {
    local ini base path
    ini=$(find_profiles_ini)
    base=$(dirname "$ini")
    path=$(awk -F= -v base="$base" '
        /^\[/ { section = $0; next }
        section ~ /^\[Install/ && $1 == "Default" && install_path == "" { install_path = $2 }
        section ~ /^\[Profile/ && $1 == "IsRelative" { relative[section] = $2 }
        section ~ /^\[Profile/ && $1 == "Path" { profile_path[section] = $2 }
        section ~ /^\[Profile/ && $1 == "Default" && $2 == 1 { fallback = section }
        function resolve(path, section) { return (relative[section] == 0 && path ~ /^\// ) ? path : base "/" path }
        END {
            if (install_path != "") print base "/" install_path
            else if (fallback != "") print resolve(profile_path[fallback], fallback)
        }' "$ini")
    [ -n "$path" ] && [ -d "$path" ] || fail "no default profile found in $ini."
    echo "$path"
}

installed_beta_version() {
    [ -n "${DEVELOPERFOX_VERSION:-}" ] && { echo "$DEVELOPERFOX_VERSION"; return; }
    local profile version
    profile=$(default_profile_dir)
    version=$(jq -r '.addons[] | select(.id == "desertfox@uhs-robert") | .version' "$profile/extensions.json" 2>/dev/null | head -n 1)
    [ -n "$version" ] || fail "the default profile has no installed DesertFox, so there is no version to stamp. Set DEVELOPERFOX_VERSION to stamp one."
    echo "$version"
}

prepare_build_worktree() {
    git -C "$main_checkout" fetch --quiet origin main
    if [ ! -e "$build_worktree/.git" ]; then
        mkdir -p "$(dirname "$build_worktree")"
        git -C "$main_checkout" worktree add --detach "$build_worktree" origin/main
    fi
    git -C "$build_worktree" checkout --quiet --detach --force origin/main
    # Keeps node_modules, so a build reinstalls only when the lock file changed.
    git -C "$build_worktree" clean --quiet -fdx -e node_modules
    local lock_hash
    lock_hash=$(sha256sum "$build_worktree/package-lock.json" | cut -d' ' -f1)
    if [ "$(cat "$build_worktree/node_modules/.developerfox_lock" 2>/dev/null)" != "$lock_hash" ]; then
        (cd "$build_worktree" && npm ci --no-audit --no-fund)
        echo "$lock_hash" >"$build_worktree/node_modules/.developerfox_lock"
    fi
}

do_build() {
    local version
    version=$(installed_beta_version)
    prepare_build_worktree
    (
        cd "$build_worktree"
        # BUILD.md steps, with the version of the installed beta so the host reads the add-on as current.
        node tools/release_stamp.mjs "$version"
        npm run build
        jq --arg version "$version" '.version = $version' dist/manifest.json >dist/manifest.json.tmp
        mv dist/manifest.json.tmp dist/manifest.json
    )
    mkdir -p "$(dirname "$output_dir")"
    local staging="$output_dir.new.$$" retired="$output_dir.old.$$"
    rm -rf "$staging"
    rsync -a --exclude='*.map' "$build_worktree/dist/" "$staging/"
    if [ -e "$output_dir" ]; then mv "$output_dir" "$retired"; fi
    mv "$staging" "$output_dir"
    rm -rf "$retired"
    echo "$version $(git -C "$build_worktree" rev-parse --short HEAD) $(date -Is)" >"$reload_stamp"
    echo "developerfox: built $(git -C "$build_worktree" rev-parse --short HEAD) as $version into $output_dir"
}

# A profile with a live lock belongs to a running Firefox. The lock is a symlink named "ip:+pid".
profile_in_use() {
    local lock pid
    lock=$(readlink "$1/lock" 2>/dev/null) || return 1
    pid=${lock##*+}
    [[ $pid =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

web_ext_command() {
    local profile=$1
    printf '%s\n' "$build_worktree/node_modules/.bin/web-ext" run \
        --source-dir "$output_dir" \
        --firefox-profile "$profile" \
        --keep-profile-changes \
        --watch-file "$reload_stamp" \
        --no-input
}

refuse() {
    echo "developerfox: $*" >&2
    command -v notify-send >/dev/null && notify-send "DeveloperFox" "$*" || true
    exit 1
}

do_run() {
    local profile
    profile=$(default_profile_dir)
    profile_in_use "$profile" && refuse "Firefox already runs on $profile. Close it, then start DeveloperFox again."
    do_build
    local -a command
    mapfile -t command < <(web_ext_command "$profile")
    if [ "${DEVELOPERFOX_DRY_RUN:-}" = 1 ]; then printf '%q ' "${command[@]}"; echo; return; fi
    exec "${command[@]}"
}

# Fills @SCRIPT@ in a template with this script's path.
render() { sed "s|@SCRIPT@|$self_dir/developerfox.sh|g" "$1"; }

do_install() {
    mkdir -p "$unit_dir" "$desktop_dir" "$state_dir"
    render "$self_dir/developerfox.desktop" >"$desktop_dir/developerfox.desktop"
    render "$self_dir/developerfox-build.service" >"$unit_dir/developerfox-build.service"
    cp "$self_dir/developerfox-build.timer" "$unit_dir/developerfox-build.timer"
    systemctl --user daemon-reload
    systemctl --user enable --now developerfox-build.timer
    echo "developerfox: installed the DeveloperFox desktop entry and the daily build timer."
}

do_uninstall() {
    systemctl --user disable --now developerfox-build.timer 2>/dev/null || true
    rm -f "$desktop_dir/developerfox.desktop" "$unit_dir/developerfox-build.service" "$unit_dir/developerfox-build.timer"
    systemctl --user daemon-reload 2>/dev/null || true
    echo "developerfox: removed the desktop entry and the timer. The build folder $output_dir stays."
}

case "${1:-}" in
    build) do_build ;;
    run) do_run ;;
    install) do_install ;;
    uninstall) do_uninstall ;;
    *) fail "usage: developerfox.sh build|run|install|uninstall" ;;
esac
