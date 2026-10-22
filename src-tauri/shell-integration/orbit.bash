# Orbit shell integration for bash (loaded with --init-file).
# Loads the user's normal startup files; hooks.bash (appended when the file is
# written) then reports prompt and command boundaries (OSC 133) and the
# working directory (OSC 7) to the terminal.

if [ -n "${ORBIT_LOGIN:-}" ]; then
  [ -r /etc/profile ] && . /etc/profile
  for __orbit_f in ~/.bash_profile ~/.bash_login ~/.profile; do
    if [ -r "$__orbit_f" ]; then . "$__orbit_f"; break; fi
  done
  unset __orbit_f
else
  [ -r /etc/bash.bashrc ] && . /etc/bash.bashrc
  [ -r ~/.bashrc ] && . ~/.bashrc
fi
