# Orbit shell integration for fish (sourced with --init-command).
if not set -q __orbit_loaded; and status is-interactive
    set -g __orbit_loaded 1
    function __orbit_prompt --on-event fish_prompt
        printf '\e]7;file://%s%s\a' (hostname) (string escape --style=url -- $PWD)
        printf '\e]133;A\a'
    end
    function __orbit_preexec --on-event fish_preexec
        printf '\e]133;C\a'
    end
    function __orbit_postexec --on-event fish_postexec
        printf '\e]133;D;%s\a' $status
    end
    # Mark the end of the prompt so the terminal knows where input starts.
    functions -c fish_prompt __orbit_user_prompt
    function fish_prompt
        __orbit_user_prompt
        printf '\e]133;B\a'
    end
end
