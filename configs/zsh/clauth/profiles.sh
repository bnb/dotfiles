# start claude through clauth: on the work profile in work repos and Gode
# routines, and on clauth's global account everywhere else

# Claude in VS Code is a work session because its process wrapper,
# configs/ai/vscode-claude.sh, starts it with `clauth start work`. Terminals
# (Gode's agent sessions included) type plain `claude`, which used to run on
# whatever it found, a CLAUDE_CONFIG_DIR inherited from the clauth session the
# shell was opened from included. That put personal sessions on tokenparty.
# So this always starts claude through clauth, on a profile picked by where it
# runs.
#
# In ~/GitHub/assistant-ui and my work MARVIN workspace, ~/marvin-work, it
# goes through the same wrapper as VS Code, and the session gets the work
# login, claude-work-settings.json and claude-work-mcp.json like VS Code's do.
# Gode routines get the same, wherever they run. Gode starts a routine by
# typing `claude` into a login zsh, but tells the session nothing that marks
# it as a routine, so this goes by where it lands: a folder routine runs in
# ~/Routines/<folder>, and a repository routine with a new checkout each run
# is on a `routine/<folder>-<time>` branch.
#
# Everywhere else it's the global account, as `clauth which` reads it outside
# any session. That's personal unless the daemon walked the fallback chain off
# it, or I asked Claude (clauth's switch_profile) or `clauth switch` to move
# it, so new sessions follow both.
#
# No flag: it does nothing without clauth, and a profile clauth can't name or
# doesn't have gets plain `claude`.
__personal_clauth="${CARGO_HOME:-$HOME/.cargo}/bin/clauth"

if [ ! -x "$__personal_clauth" ]
then
  __personal_debug "skipping the claude wrapper: no clauth at $__personal_clauth"
  unset __personal_clauth
  return 0
fi

unset __personal_clauth
__personal_debug "wrapping claude to start through clauth"

claude() {
  local clauth="${CARGO_HOME:-$HOME/.cargo}/bin/clauth"
  local profile
  case "${PWD:A}/" in
    "${PERSONAL_GITHUB_DIR:A}/assistant-ui/"* | "${HOME:A}/marvin-work/"* | "${HOME:A}/Routines/"*)
      profile=work ;;
    *)
      if [[ "$(git symbolic-ref --quiet --short HEAD 2>/dev/null)" == routine/* ]]
      then
        profile=work
      else
        profile="$(env -u CLAUDE_CONFIG_DIR "$clauth" which 2>/dev/null)"
      fi ;;
  esac

  # every `clauth start` session sets CLAUDE_CONFIG_DIR to its profile's
  # runtime, and shells opened from one inherit it. A runtime of the right
  # profile is settled already; any other one is replaced
  if [ -z "$profile" ] || [ ! -f "$HOME/.clauth/profiles/$profile/config.toml" ] || [[ "${CLAUDE_CONFIG_DIR:A}/" == "${HOME:A}/.clauth/profiles/$profile/"* ]]
  then
    command claude "$@"
  elif [[ "$profile" == work ]]
  then
    "$PERSONAL_DOTFILES_PATH/configs/ai/vscode-claude.sh" "$(whence -p claude)" "$@"
  else
    # --with-fallback moves the session along the fallback chain as each
    # account runs out, and back to personal once it has headroom. clauth
    # refuses it for a profile outside the chain, and for one with its own
    # base_url (tokenparty) even inside it, since only OAuth accounts can
    # fall back. those start without it
    local toml chain
    local -a fallback
    [ -f "$HOME/.clauth/profiles.toml" ] && toml="$(<"$HOME/.clauth/profiles.toml")"
    [[ "$toml" == *"fallback_chain = ["* ]] && chain="${${toml#*fallback_chain = \[}%%\]*}"
    [[ "$chain" == *"\"$profile\""* ]] &&
      ! command grep -q '^base_url *=' "$HOME/.clauth/profiles/$profile/config.toml" 2>/dev/null &&
      fallback=(--with-fallback)
    # clauth reads its own flags up to the profile name, so `--` keeps
    # claude's (`--help`, say) from being taken for clauth's
    "$clauth" start "${fallback[@]}" "$profile" -- "$@"
  fi
}
