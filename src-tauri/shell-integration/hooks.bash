# Orbit hooks for bash: OSC 133 prompt/command boundaries and OSC 7 cwd.
# Shared by local shells (after orbit.bash) and SSH sessions (sent at login).

if [ -z "${__orbit_loaded:-}" ] && [[ $- == *i* ]]; then
  __orbit_loaded=1

  __orbit_urlencode() {
    local s=$1 out="" c i
    for ((i = 0; i < ${#s}; i++)); do
      c=${s:i:1}
      case "$c" in
        [a-zA-Z0-9/._~-]) out+=$c ;;
        *) printf -v c '%%%02X' "'$c"; out+=$c ;;
      esac
    done
    printf '%s' "$out"
  }

  # Tells the terminal the shell's own command names (aliases, functions,
  # builtins, keywords) and PATH, whose programs the terminal lists itself
  # (scanning PATH here is slow, e.g. Windows folders under WSL). Sent again
  # whenever PATH or the alias count changes.
  __orbit_commands_key=
  __orbit_report_commands() {
    local key="$PATH:${#BASH_ALIASES[@]}"
    # bash 3.2 (macOS) has no BASH_ALIASES: the alias list itself is the key.
    ((BASH_VERSINFO[0] < 4)) && key="$PATH:$(alias -p)"
    [[ $key == "$__orbit_commands_key" ]] && return
    __orbit_commands_key=$key
    # No mapfile: bash 3.2 lacks it.
    local names
    names=$(compgen -abk -A function)
    printf '\e]6973;commands;%s\a' "${names//$'\n'/ }"
    printf '\e]6973;path;%s\a' "$PATH"
    # Alias definitions as name=value, separated by ␟ (U+241F; the terminal drops control characters in OSC).
    local a v q="'\\''"
    printf '\e]6973;aliases;'
    if ((BASH_VERSINFO[0] >= 4)); then
      for a in "${!BASH_ALIASES[@]}"; do printf '%s=%s␟' "$a" "${BASH_ALIASES[$a]//[$'\a\e']/}"; done
    else
      # Lines of "alias name='value'", inner quotes written as '\''.
      while IFS= read -r a; do
        a=${a#alias }
        v=${a#*=}
        v=${v#\'}
        v=${v%\'}
        v=${v//"$q"/\'}
        printf '%s=%s␟' "${a%%=*}" "${v//[$'\a\e']/}"
      done < <(alias -p)
    fi
    printf '\a'
  }

  # Context for the prompt chips: git branch, virtualenv / conda, kube context,
  # AWS profile. Plain shell, no programs started (it runs before every prompt).
  __orbit_report_context() {
    local branch="" d=$PWD head kube="" kc k v
    while [[ -n $d ]]; do
      if [[ -r $d/.git/HEAD ]]; then
        read -r head < "$d/.git/HEAD"
        branch=${head#ref: refs/heads/}
        [[ $branch == "$head" ]] && branch=${head:0:7}
        break
      fi
      d=${d%/*}
    done
    kc=${KUBECONFIG%%:*}
    kc=${kc:-$HOME/.kube/config}
    if [[ -r $kc ]]; then
      while read -r k v; do
        [[ $k == current-context: ]] && kube=$v && break
      done < "$kc"
    fi
    printf '\e]6973;context;git=%s␟venv=%s␟conda=%s␟kube=%s␟aws=%s\a' \
      "$branch" "${VIRTUAL_ENV##*/}" "${CONDA_DEFAULT_ENV:-}" "$kube" "${AWS_PROFILE:-}"
  }

  __orbit_precmd() {
    local code=$?
    # D closes the previous command (the terminal ignores it if none ran).
    printf '\e]133;D;%s\a' "$code"
    printf '\e]7;file://%s%s\a' "${HOSTNAME:-localhost}" "$(__orbit_urlencode "$PWD")"
    __orbit_report_commands
    __orbit_report_context
    # Re-wrap the prompt if something replaced PS1.
    if [[ $PS1 != *'133;B'* ]]; then
      PS1='\[\e]133;A\a\]'"$PS1"'\[\e]133;B\a\]'
    fi
    return $code
  }

  if ((BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4))); then
    # PS0 is printed after a command line is read, right before it runs.
    PS0='\[\e]133;C\a\]'"${PS0:-}"
  else
    # bash < 4.4 has no PS0: the first DEBUG trap after the prompt marks the start.
    __orbit_armed=
    __orbit_arm() { __orbit_armed=1; }
    __orbit_debug() {
      [[ -n $__orbit_armed ]] || return 0
      case $BASH_COMMAND in __orbit_*) return 0 ;; esac
      __orbit_armed=
      printf '\e]133;C\a'
    }
    trap '__orbit_debug' DEBUG
  fi
  if [[ -z ${PROMPT_COMMAND:-} ]]; then
    PROMPT_COMMAND=__orbit_precmd
  elif [[ $PROMPT_COMMAND != *__orbit_precmd* ]]; then
    PROMPT_COMMAND="__orbit_precmd;${PROMPT_COMMAND}"
  fi
  # Arming goes last, after every other prompt command has run.
  if declare -F __orbit_arm >/dev/null; then PROMPT_COMMAND="${PROMPT_COMMAND};__orbit_arm"; fi
fi
