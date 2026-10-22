# Orbit shell integration for zsh: user's .zshrc first, then hooks.zsh
# (appended when the file is written).
ZDOTDIR=${ORBIT_USER_ZDOTDIR:-$HOME}
[[ -r $ZDOTDIR/.zshrc ]] && source $ZDOTDIR/.zshrc
