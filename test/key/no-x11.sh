#!/usr/bin/env bash
# Runs a session's headless labwc so that it can never open an X11 display, whatever state the lock files in /tmp are in:
#   no-x11.sh <runtime dir> <config dir> labwc -C <config dir>
# It execs, so the pid and the command line that session.mjs looks for are labwc's own. If any step fails, labwc is not
# started at all. Needs util-linux and unprivileged user namespaces.
#
# labwc has no switch for Xwayland. wlroots takes the first display whose /tmp/.X<n>-lock is missing and removes the
# socket of that number, so a lost /tmp/.X0-lock costs the desktop it runs on its display :0.
# - An Xwayland that cannot be executed makes wlroots give up before it touches a lock or socket. WLR_XWAYLAND pointing
#   at nothing does the opposite: with it set, wlroots skips that check and opens the display.
# - The private /tmp and network namespace (abstract sockets belong to the latter) only matter if a later wlroots drops
#   the check: the display it opens is then one nobody else can see. Of the real /tmp, labwc keeps only the two dirs.
set -euo pipefail

usage='usage: no-x11.sh <runtime dir> <config dir> labwc [args...]'
runtime_dir=${1:?$usage}
config_dir=${2:?$usage}
shift 2
# shellcheck disable=SC2016 # expanded by the inner shell
exec unshare --user --map-current-user --keep-caps --mount --net sh -euc '
  if [ -e /usr/bin/Xwayland ]; then mount --bind /dev/null /usr/bin/Xwayland; fi
  mount -t tmpfs -o mode=1777 tmpfs /mnt
  for kept_dir in "$1" "$2"; do
    case $kept_dir in
      /tmp/*)
        mkdir -p "/mnt/${kept_dir#/tmp/}"
        mount --bind "$kept_dir" "/mnt/${kept_dir#/tmp/}"
        ;;
    esac
  done
  mount --move /mnt /tmp
  shift 2
  exec "$@"
' sh "$runtime_dir" "$config_dir" "$@"
