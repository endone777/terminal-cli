# Orbit hooks for zsh: OSC 133 prompt/command boundaries and OSC 7 cwd.
# Shared by local shells (after .zshrc) and SSH sessions (sent at login).

if [[ -z ${__orbit_loaded:-} && -o interactive ]]; then
  __orbit_loaded=1
  __orbit_running=

  # Tells the terminal the shell's own command names and PATH (see hooks.bash).
  __orbit_commands_key=
  __orbit_report_commands() {
    local key="$PATH:${#aliases}:${#functions}"
    [[ $key == $__orbit_commands_key ]] && return
    __orbit_commands_key=$key
    printf '\e]6973;commands;%s\a' "${(j: :)${(k)aliases}} ${(j: :)${(k)functions}} ${(j: :)${(k)builtins}} ${(j: :)${(k)reswords}}"
    printf '\e]6973;path;%s\a' "$PATH"
    # Alias definitions as name=value, separated by ␟ (U+241F; the terminal drops control characters in OSC).
    local k
    printf '\e]6973;aliases;'
    for k in ${(k)aliases}; do printf '%s=%s␟' "$k" "${aliases[$k]//[$'\a\e']/}"; done
    printf '\a'
  }

  # Context for the prompt chips (see hooks.bash).
  __orbit_report_context() {
    local branch="" d=$PWD head kube="" kc k v
    while [[ -n $d ]]; do
      if [[ -r $d/.git/HEAD ]]; then
        read -r head < "$d/.git/HEAD"
        branch=${head#ref: refs/heads/}
        [[ $branch == "$head" ]] && branch=${head[1,7]}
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
      "$branch" "${VIRTUAL_ENV:t}" "${CONDA_DEFAULT_ENV:-}" "$kube" "${AWS_PROFILE:-}"
  }

  __orbit_precmd() {
    local code=$?
    [[ -n $__orbit_running ]] && printf '\e]133;D;%s\a' $code
    __orbit_running=
    printf '\e]7;file://%s%s\a' "${HOST:-localhost}" "${PWD// /%20}"
    __orbit_report_commands
    __orbit_report_context
    if [[ $PS1 != *'133;B'* ]]; then
      PS1=$'%{\e]133;A\a%}'"$PS1"$'%{\e]133;B\a%}'
    fi
  }
  __orbit_preexec() {
    __orbit_running=1
    printf '\e]133;C\a'
  }
  autoload -Uz add-zsh-hook
  add-zsh-hook precmd __orbit_precmd
  add-zsh-hook preexec __orbit_preexec
fi
