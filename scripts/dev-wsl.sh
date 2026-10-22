#!/usr/bin/env bash
# Runs `tauri dev` under WSLg. WSLg ignores Windows layout switching, so set up
# us+ru layouts on the X server (switch with Alt+Shift) and force the X11 backend.
set -e
if command -v setxkbmap >/dev/null; then
  setxkbmap -layout "${ORBIT_XKB_LAYOUTS:-us,ru}" -option "" -option "${ORBIT_XKB_TOGGLE:-grp:alt_shift_toggle}"
else
  echo "setxkbmap not found: sudo apt install x11-xkb-utils (needed for layout switching)" >&2
fi
export GDK_BACKEND=x11
exec npm run tauri dev
