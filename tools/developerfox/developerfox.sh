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
lock_file="$output_dir.lock"
dedicated_worktree=$(dirname "$main_checkout")/desertfox-worktrees/developerfox
unit_dir=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
desktop_dir=${XDG_DATA_HOME:-$HOME/.local/share}/applications

notified=0
# Seconds a build waits for another one. The timer build does not wait. The launch waits, so a start at login survives the timer build.
build_wait=0
fail() { echo "developerfox: $*" >&2; exit 1; }

# The timer and the desktop entry show no terminal, so a failure there reaches the owner only as a notification.
notify_failure() {
    local status=$?
    [ "$status" -ne 0 ] && [ "$notified" = 0 ] && command -v notify-send >/dev/null && notify-send "DeveloperFox" "$1 failed. Run 'just developerfox-build' in a terminal to see why." || true
}

# Firefox moved its profiles to ~/.config/mozilla on newer builds.
find_profiles_ini() {
    [ -n "$profiles_ini" ] && { echo "$profiles_ini"; return; }
    local candidate
    for candidate in "$HOME/.mozilla/firefox/profiles.ini" "${XDG_CONFIG_HOME:-$HOME/.config}/mozilla/firefox/profiles.ini"; do
        [ -f "$candidate" ] && { echo "$candidate"; return; }
    done
    fail "no profiles.ini under ~/.mozilla/firefox or ~/.config/mozilla/firefox."
}

# The profile Firefox opens by default: the Default= of an [Install...] section, else the profile marked Default=1. Firefox names the section by a hash of its install folder, so with several installs set DEVELOPERFOX_INSTALL_HASH to the hash of the one to launch (the first section wins otherwise).
default_profile_dir() {
    local ini base path
    ini=$(find_profiles_ini)
    base=$(dirname "$ini")
    path=$(awk -v base="$base" -v want="${DEVELOPERFOX_INSTALL_HASH:-}" '
        function value(line) { return substr(line, index(line, "=") + 1) }
        /^\[/ { section = $0; next }
        section ~ /^\[Install/ && $0 ~ /^Default=/ && install_path == "" && (want == "" || section == "[Install" want "]") { install_path = value($0) }
        section ~ /^\[Profile/ && $0 ~ /^IsRelative=/ { relative[section] = value($0) }
        section ~ /^\[Profile/ && $0 ~ /^Path=/ { profile_path[section] = value($0) }
        section ~ /^\[Profile/ && $0 ~ /^Default=1/ { fallback = section }
        function resolve(path, section) { return (relative[section] == 0 && path ~ /^\//) ? path : base "/" path }
        END {
            if (install_path != "") print (install_path ~ /^\// ? install_path : base "/" install_path)
            else if (fallback != "" && want == "") print resolve(profile_path[fallback], fallback)
        }' "$ini")
    [ -z "$path" ] && [ -n "${DEVELOPERFOX_INSTALL_HASH:-}" ] && fail "$ini has no [Install${DEVELOPERFOX_INSTALL_HASH}] section with a Default profile."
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

# Refuses any worktree but the dedicated one: the reset below deletes everything uncommitted in it.
check_build_worktree() {
    local resolved
    resolved=$(realpath -m "$build_worktree")
    [ "$resolved" = "$(realpath -m "$dedicated_worktree")" ] && return
    [ "$resolved" = "$(realpath -m "$main_checkout")" ] && fail "the build worktree is the main checkout. Nothing was touched."
    if git -C "$main_checkout" worktree list --porcelain | grep -qxF "worktree $resolved"; then
        fail "$resolved is a worktree of this repository other than the dedicated one. Nothing was touched."
    fi
}

# One build at a time: the timer, the desktop entry and a hand run share the build worktree and the output folder. The lock lives in a subshell, so web-ext does not inherit it.
do_build() (
    exec 9>"$lock_file"
    if [ "$build_wait" -gt 0 ]; then
        flock -n 9 || { echo "developerfox: another build is running. Waiting up to $build_wait s for it." >&2; flock -w "$build_wait" 9 || fail "the running build did not end within $build_wait s."; }
    else
        flock -n 9 || fail "another build is running. Try again when it ends."
    fi
    local version
    version=$(installed_beta_version)
    check_build_worktree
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
    trap 'rm -rf "$staging"' EXIT
    rm -rf "$staging"
    rsync -a --exclude='*.map' "$build_worktree/dist/" "$staging/"
    if [ -e "$output_dir" ]; then mv "$output_dir" "$retired"; fi
    mv "$staging" "$output_dir"
    rm -rf "$retired"
    echo "$version $(git -C "$build_worktree" rev-parse --short HEAD) $(date -Is)" >"$reload_stamp"
    echo "developerfox: built $(git -C "$build_worktree" rev-parse --short HEAD) as $version into $output_dir"
)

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
    notified=1
    exit 1
}

do_run() {
    local profile
    profile=$(default_profile_dir)
    profile_in_use "$profile" && refuse "Firefox already runs on $profile. Close it, then start DeveloperFox again."
    build_wait=300
    do_build
    # The build takes minutes, and Firefox may have started meanwhile.
    profile_in_use "$profile" && refuse "Firefox started on $profile during the build. Close it, then start DeveloperFox again."
    local -a command
    mapfile -t command < <(web_ext_command "$profile")
    if [ "${DEVELOPERFOX_DRY_RUN:-}" = 1 ]; then printf '%q ' "${command[@]}"; echo; return; fi
    exec "${command[@]}"
}

# Escapes a path for a quoted ExecStart= (systemd.service) or Exec= (desktop entry) value.
escape_systemd() { local v=${1//\\/\\\\}; v=${v//\"/\\\"}; v=${v//%/%%}; echo "${v//\$/\$\$}"; }
escape_desktop() { local v=${1//\\/\\\\}; v=${v//\"/\\\"}; v=${v//\`/\\\`}; v=${v//\$/\\\$}; v=${v//%/%%}; echo "${v//\\/\\\\}"; }

# Fills @SCRIPT@ in a template (the second argument names the escape function). Bash replacement, not sed, so any path character is safe.
render() {
    local template escaped
    template=$(<"$1")
    escaped=$("$2" "$install_script")
    printf '%s\n' "${template//@SCRIPT@/"$escaped"}"
}

do_install() {
    # The checkout the timer and the entry run from must outlive any branch worktree this script runs in.
    install_script=$main_checkout/tools/developerfox/developerfox.sh
    [ -x "$install_script" ] || fail "$install_script is missing. Merge this change into the main checkout first."
    mkdir -p "$unit_dir" "$desktop_dir"
    render "$self_dir/developerfox.desktop" escape_desktop >"$desktop_dir/developerfox.desktop"
    render "$self_dir/developerfox-build.service" escape_systemd >"$unit_dir/developerfox-build.service"
    cp "$self_dir/developerfox-build.timer" "$unit_dir/developerfox-build.timer"
    systemctl --user daemon-reload
    systemctl --user enable --now developerfox-build.timer
    echo "developerfox: installed the DeveloperFox desktop entry and the daily build timer."
}

do_uninstall() {
    systemctl --user disable --now developerfox-build.timer 2>/dev/null || true
    rm -f "$desktop_dir/developerfox.desktop" "$unit_dir/developerfox-build.service" "$unit_dir/developerfox-build.timer" "$reload_stamp" "$lock_file"
    systemctl --user daemon-reload 2>/dev/null || true
    # Unregisters the build worktree from the main checkout. Only the dedicated one, never an override.
    [ -e "$dedicated_worktree/.git" ] && git -C "$main_checkout" worktree remove --force "$dedicated_worktree"
    echo "developerfox: removed the desktop entry, the timer, the build worktree and the reload stamp. The build folder $output_dir stays."
}

case "${1:-}" in
    build) trap 'notify_failure build' EXIT; do_build ;;
    run) trap 'notify_failure run' EXIT; do_run ;;
    install) do_install ;;
    uninstall) do_uninstall ;;
    profile) default_profile_dir ;;
    profile-in-use) profile_in_use "$(default_profile_dir)" ;;
    *) fail "usage: developerfox.sh build|run|install|uninstall|profile|profile-in-use" ;;
esac
