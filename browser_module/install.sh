#!/usr/bin/env bash
# Installs the DesertFox browser module into Firefox's drop-in folder, or removes it with --uninstall. Run it with sudo.
# Usage: sudo browser_module/install.sh [--uninstall] [--no-loader] [--run-existing]
# DESERTFOX_FIREFOX_DIR names the Firefox install folder when it is not /usr/lib/firefox.
# When no AutoConfig loader exists, it also writes loader/mozilla.cfg and defaults/pref/autoconfig.js (see docs/design/browser_module.md, "The loader"). It changes nothing when any state is unclear.
# The module needs DesertFox 1.0.3, or a beta whose settings page shows the level of the module. An older DesertFox leaves most of its features off.
set -euo pipefail
export LC_ALL=C

firefox_dir=${DESERTFOX_FIREFOX_DIR:-/usr/lib/firefox}
drop_in_dir="$firefox_dir/chrome.d"
pref_dir="$firefox_dir/defaults/pref"
cfg_path="$firefox_dir/mozilla.cfg"
autoconfig_path="$pref_dir/autoconfig.js"
source_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# Every module file, the core and each feature. test/key/firefox_copy.mjs installs the same set.
module_name='^desertfox-[a-z0-9-]+\.js$'
loader_marker='// desertfox-loader v1'
# Every shipped version of the two loader files. A file is ours only when it matches one of these, so an edited copy counts as foreign. A new version adds a hash and keeps the old ones.
shipped_cfg_sha256=(4164569fd57faf07fe1dd92ee9e976d775e445bd5b89c370e2237a9cefe40066)
shipped_autoconfig_sha256=(b2352e01c88089103a0435fbcfad128e63983289b93d58bfb1ecda77c4314827)

die() {
  echo "browser module install: $*" >&2
  exit 1
}

usage="usage: install.sh [--uninstall] [--no-loader] [--run-existing]"
mode=install
add_loader=yes
run_existing=no
for arg in "$@"; do
  case "$arg" in
    --uninstall) mode=uninstall ;;
    --no-loader) add_loader=no ;;
    --run-existing) run_existing=yes ;;
    *) die "unknown argument $arg ($usage)" ;;
  esac
done
[ "$mode" = install ] || [ "$add_loader $run_existing" = "yes no" ] || die "--uninstall takes no other argument ($usage)"

[ "$(id -u)" -eq 0 ] || die "run it with sudo: the drop-in folder belongs to root"

# A folder is safe when it is real, owned by root, and no group or other can write it. The loader skips any other folder.
require_safe_folder() {
  [ ! -L "$1" ] && [ -d "$1" ] || die "$1 is not a real folder (a link or missing). Set DESERTFOX_FIREFOX_DIR if Firefox is in another folder. --no-loader installs only the module files, for a Firefox whose AutoConfig loader you set up yourself. To set it up by hand, copy browser_module/loader/mozilla.cfg and autoconfig.js from a checkout of the repository."
  [ "$(stat -c %u "$1")" -eq 0 ] || die "$1 is not owned by root"
  (( ($(stat -c %#a "$1") & 8#022) == 0 )) || die "$1 can be written by group or others"
}

exists_or_linked() { [ -e "$1" ] || [ -L "$1" ]; }

installed_names() {
  find "$drop_in_dir" -maxdepth 1 -type f -printf '%f\n' | grep -E "$module_name" || true
}

# Names in chrome.d that end in .js and are not module files: they run in every window once a loader reads the folder.
other_scripts() {
  [ -d "$drop_in_dir" ] || return 0
  find "$drop_in_dir" -maxdepth 1 -name '*.js' -printf '%f\n' | { grep -vE "$module_name" || true; } | sort
}

sha_of() { sha256sum -- "$1" | cut -d' ' -f1; }

in_list() {
  local wanted=$1 hash
  shift
  for hash in "$@"; do [ "$hash" = "$wanted" ] && return 0; done
  return 1
}

# Prints absent, ours or other. Ours is a plain file with the marker line and a shipped hash.
file_state() {
  local path=$1
  local -n hashes=$2
  exists_or_linked "$path" || { echo absent; return; }
  [ -f "$path" ] && [ ! -L "$path" ] || { echo other; return; }
  if in_list "$(sha_of "$path")" "${hashes[@]}" && grep -qxF -- "$loader_marker" "$path"; then echo ours; else echo other; fi
}

part_of() { echo "$(dirname "$1")/.$(basename "$1").part"; }

# A leftover part file of an interrupted run is ours to overwrite. A link or folder under that name is not.
require_free_part() {
  local part
  part=$(part_of "$1")
  if exists_or_linked "$part"; then
    [ -f "$part" ] && [ ! -L "$part" ] || die "$part exists and is not a plain file. Nothing changed."
  fi
}

# A dot name Firefox ignores, mode and owner set at creation, flushed, then renamed inside the same folder. The rename replaces a link at the target and never follows it.
put_file() {
  local source=$1 target=$2 part
  part=$(part_of "$target")
  install -m 0644 -o root -g root -- "$source" "$part"
  sync -- "$part"
  mv -f -- "$part" "$target"
  sync -- "$(dirname "$target")"
  echo "wrote $target"
}

remove_ours() {
  local path=${1:?} state
  state=$(file_state "$path" "$2")
  [ "$state" = ours ] || return 0
  rm -f -- "${path:?}"
  echo "removed $path"
}

# Sets pref_seen, pref_filename, pref_obscure and pref_sandbox from every defaults/pref/*.js. Dies on any use it cannot read for certain.
read_prefs() {
  pref_seen=no
  local pref_line='^[[:space:]]*pref\("general\.config\.(filename|obscure_value|sandbox_enabled)",[[:space:]]*("[A-Za-z0-9._-]+"|[0-9]+|true|false)\);[[:space:]]*$'
  local file line name value
  local -A seen=()
  shopt -s nullglob
  for file in "$pref_dir"/*.js; do
    grep -q 'general\.config' -- "$file" || continue
    pref_seen=yes
    ! grep -q '/\*' -- "$file" || die "$file mentions general.config in a file with a block comment, so its prefs cannot be read for certain. Nothing changed."
    while IFS= read -r line || [ -n "$line" ]; do
      [[ "$line" == *general.config* ]] || continue
      [[ "$line" =~ ^[[:space:]]*(//|\*) ]] && continue
      if [[ "$line" =~ $pref_line ]]; then
        name=${BASH_REMATCH[1]} value=${BASH_REMATCH[2]}
        [ -z "${seen[$name]:-}" ] || [ "${seen[$name]}" = "$value" ] || die "general.config.$name is set to different values in $pref_dir. Nothing changed."
        seen[$name]=$value
      else
        die "$file uses general.config in a way this script cannot read: $line. Nothing changed."
      fi
    done < "$file"
  done
  shopt -u nullglob
  pref_filename=${seen[filename]:-} pref_obscure=${seen[obscure_value]:-} pref_sandbox=${seen[sandbox_enabled]:-}
}

refuse_foreign() {
  die "$1 Nothing changed. Make that loader read chrome.d (obscure_value 0, sandbox_enabled false, a handler for browser-delayed-startup-finished), or run again with --no-loader."
}

if [ "$mode" = uninstall ]; then
  if exists_or_linked "$drop_in_dir"; then require_safe_folder "$drop_in_dir"; fi
  autoconfig_state=$(file_state "$autoconfig_path" shipped_autoconfig_sha256)
  cfg_state=$(file_state "$cfg_path" shipped_cfg_sha256)
  # A loader file is removed only from a folder that passes the install checks. Otherwise it stays, and the module files still go.
  folders_safe() { ( require_safe_folder "$firefox_dir" && require_safe_folder "$pref_dir" ) > /dev/null 2>&1; }
  if [ "$autoconfig_state" = other ] || [ "$cfg_state" = other ]; then
    echo "kept the loader files: autoconfig.js is $autoconfig_state and mozilla.cfg is $cfg_state, and a loader goes only when both are ours and unchanged."
  elif [ "$autoconfig_state$cfg_state" = absentabsent ]; then
    :
  elif [ "$cfg_state" != absent ] && [ -n "$(other_scripts)" ]; then
    echo "kept the loader: other scripts still run from $drop_in_dir: $(other_scripts | tr '\n' ' ')"
  elif ! folders_safe; then
    echo "kept the loader files: $firefox_dir or $pref_dir is a link, not owned by root or open to group or others."
  else
    # autoconfig.js goes first: Firefox must never name a cfg that is gone.
    remove_ours "$autoconfig_path" shipped_autoconfig_sha256
    remove_ours "$cfg_path" shipped_cfg_sha256
  fi
  if [ -d "$drop_in_dir" ]; then
    while IFS= read -r name; do
      [ -n "$name" ] || continue
      rm -f -- "${drop_in_dir:?}/${name:?}"
      echo "removed $drop_in_dir/$name"
    done < <(installed_names)
  fi
  echo "browser module removed from $drop_in_dir. Restart Firefox."
  exit 0
fi

mapfile -t wanted < <(find "$source_dir" -maxdepth 1 -type f -printf '%f\n' | grep -E "$module_name" | sort)
[ "${#wanted[@]}" -gt 0 ] || die "no module files in $source_dir"

# Plan first, write after. loader_plan is none (write both files), repair or refresh (the cfg only) or no (write nothing).
loader_plan=no
if [ "$add_loader" = yes ]; then
  [ -f "$source_dir/loader/mozilla.cfg" ] && [ -f "$source_dir/loader/autoconfig.js" ] || die "the loader files are missing from $source_dir/loader"
  require_safe_folder "$firefox_dir"
  require_safe_folder "$pref_dir"
  [ -w "$firefox_dir" ] && [ -w "$pref_dir" ] || die "$firefox_dir or $pref_dir is on a read-only mount"
  in_list "$(sha_of "$source_dir/loader/mozilla.cfg")" "${shipped_cfg_sha256[@]}" && in_list "$(sha_of "$source_dir/loader/autoconfig.js")" "${shipped_autoconfig_sha256[@]}" || die "the loader files in $source_dir/loader are not a shipped version (add their hashes to install.sh)"
  read_prefs
  autoconfig_state=$(file_state "$autoconfig_path" shipped_autoconfig_sha256)
  cfg_state=$(file_state "$cfg_path" shipped_cfg_sha256)
  if [ "$pref_seen" = no ]; then
    [ "$autoconfig_state" = absent ] || die "$autoconfig_path exists and this script cannot read it. Nothing changed."
    [ "$cfg_state" != other ] || die "$cfg_path exists and is not ours. Nothing changed."
    loader_plan=none
  else
    [ -n "$pref_filename" ] || die "general.config is set in $pref_dir without a filename. Nothing changed."
    pref_filename=${pref_filename//\"/}
    [[ "$pref_filename" =~ ^[A-Za-z0-9_-][A-Za-z0-9._-]*$ ]] || die "general.config.filename is not a plain file name. Nothing changed."
    if [ "$autoconfig_state" = ours ]; then
      # Our autoconfig.js sets all three prefs, so another file that overrides one shows up as a different value in read_prefs.
      case "$cfg_state" in
        ours) if [ "$(sha_of "$cfg_path")" != "$(sha_of "$source_dir/loader/mozilla.cfg")" ]; then loader_plan=refresh; fi ;;
        absent) loader_plan=repair ;;
        *) die "autoconfig.js is ours but mozilla.cfg is not. Nothing changed." ;;
      esac
    else
      target="$firefox_dir/$pref_filename"
      [ -f "$target" ] || refuse_foreign "AutoConfig names $target, which is missing: Firefox will not start until it exists or its autoconfig.js is removed."
      [ "$pref_obscure $pref_sandbox" = "0 false" ] || refuse_foreign "AutoConfig reads $target with obscure_value ${pref_obscure:-unset} and sandbox_enabled ${pref_sandbox:-unset}."
      { grep -q 'chrome\.d' -- "$target" && grep -q 'browser-delayed-startup-finished' -- "$target"; } || refuse_foreign "AutoConfig reads $target, which does not read chrome.d."
    fi
  fi
  if [ "$loader_plan" = none ] && [ "$run_existing" = no ] && [ -n "$(other_scripts)" ]; then
    die "$drop_in_dir holds scripts this script did not write, and nothing runs them today. A loader would run them in every window with full browser rights: $(other_scripts | tr '\n' ' '). Nothing changed. Check them, then run again with --run-existing, or use --no-loader."
  fi
fi
if [ "$loader_plan" = none ] && ! exists_or_linked "$drop_in_dir"; then
  make_folder=yes
else
  make_folder=no
  exists_or_linked "$drop_in_dir" || die "$drop_in_dir is missing. Install a loader that reads it first."
  require_safe_folder "$drop_in_dir"
  [ -w "$drop_in_dir" ] || die "$drop_in_dir is on a read-only mount"
fi

for name in "${wanted[@]}"; do require_free_part "$drop_in_dir/$name"; done
[ "$loader_plan" = no ] || require_free_part "$cfg_path"
[ "$loader_plan" != none ] || require_free_part "$autoconfig_path"

if [ "$make_folder" = yes ]; then
  mkdir -m 0755 -- "$drop_in_dir"
  echo "made folder $drop_in_dir"
fi
for name in "${wanted[@]}"; do
  put_file "$source_dir/$name" "$drop_in_dir/$name"
done
# A feature file that a newer checkout renamed or dropped goes too.
while IFS= read -r name; do
  [ -n "$name" ] || continue
  in_list "$name" "${wanted[@]}" || {
    rm -f -- "${drop_in_dir:?}/${name:?}"
    echo "removed $drop_in_dir/$name"
  }
done < <(installed_names)
# The cfg first and autoconfig.js last: Firefox looks for the cfg only once autoconfig.js names it.
[ "$loader_plan" = no ] || put_file "$source_dir/loader/mozilla.cfg" "$cfg_path"
[ "$loader_plan" != none ] || put_file "$source_dir/loader/autoconfig.js" "$autoconfig_path"

echo "browser module installed in $drop_in_dir."
echo "Remove everything this script wrote with its option --uninstall. The page of :browser_module.install in DesertFox shows how."
[ "$loader_plan" = no ] || echo "Remove only the loader by hand, in this order: sudo rm $autoconfig_path $cfg_path"
echo "Set desertfox.browser_module.enabled to true in about:config, turn on the setting browser_module in DesertFox, then restart Firefox. Restart at once after an update too: until then, new windows can mix old and new module files."
echo "It needs DesertFox 1.0.3, or a beta whose settings page shows the level of the module. An older DesertFox leaves most of its features off."
