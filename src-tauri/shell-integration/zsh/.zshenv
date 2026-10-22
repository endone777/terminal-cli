# Orbit: load the user's .zshenv from their real ZDOTDIR, then keep ours for the rest.
__orbit_self_zdotdir=$ZDOTDIR
ZDOTDIR=${ORBIT_USER_ZDOTDIR:-$HOME}
[[ -r $ZDOTDIR/.zshenv ]] && source $ZDOTDIR/.zshenv
ORBIT_USER_ZDOTDIR=$ZDOTDIR
ZDOTDIR=$__orbit_self_zdotdir
