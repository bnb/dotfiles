#!/usr/bin/env bash
# Tests for automation-accounts.sh's Tangled side: bash configs/ai/test-automation-accounts.sh
#
# Runs the script against a temp HOME with stand-ins for `tangled`, `gh` and
# `curl` on PATH, a real ssh-agent playing 1Password's, and Claude Code, clauth
# and Codex configs that still hold what the tg-era script wrote. Nothing
# outside the temp dir is read or written, and nothing goes to the network.
# AUTOMATION_ACCOUNTS points it at another copy of the script.
# shellcheck disable=SC2329 # the helpers are called through check
set -u

script="${AUTOMATION_ACCOUNTS:-$(cd "$(dirname "$0")" && pwd)/automation-accounts.sh}"
s="$(cd "$(mktemp -d)" && pwd -P)"
agent_pid=""
trap '[ -n "$agent_pid" ] && kill "$agent_pid" 2>/dev/null; rm -rf "$s"' EXIT

export HOME="$s/home"
unset XDG_CONFIG_HOME CODEX_HOME AI_AGENTS_DIR AI_GITHUB_DIR AI_TANGLED_DIR AI_TANGLED_HANDLE
unset TANGLED_STATE_DIR TANGLED_USER GIT_CONFIG_GLOBAL GH_TOKEN GITHUB_TOKEN
export GIT_CONFIG_NOSYSTEM=1
auto="$HOME/.config/tangled-automation"
agents="$HOME/.config/ai-agents"
me_did="did:plc:me" bot_did="did:plc:bot"

# --- stand-ins ----------------------------------------------------------------

mkdir -p "$s/bin" "$HOME/.claude" "$HOME/.codex" "$HOME/.clauth/profiles/personal" "$HOME/.clauth/profiles/work"

# tangled: each state dir holds "<did> <handle>" in whoami, and login writes
# whoever $FAKE_LOGIN_AS names. `auth status` prints whoami, whatever the
# template, and fails when a clone pin or TANGLED_USER would have mattered.
cat > "$s/bin/tangled" <<'EOF'
#!/usr/bin/env bash
state="${TANGLED_STATE_DIR:-$HOME/.local/state/tangled}"
[ -z "${TANGLED_USER:-}" ] || { echo "TANGLED_USER leaked in" >&2; exit 9; }
[ "$PWD" = / ] || { echo "ran outside / ($PWD)" >&2; exit 9; }
case "$1 $2" in
  "auth status") cat "$state/whoami" 2>/dev/null; exit 1 ;;
  "auth login")
    mkdir -p "$state"
    printf '%s\n' "$FAKE_LOGIN_AS" > "$state/whoami"
    printf '{"default":"%s","accounts":[{"did":"%s"}]}\n' "${FAKE_LOGIN_AS%% *}" "${FAKE_LOGIN_AS%% *}" > "$state/accounts.json"
    ;;
  "auth logout") rm -f "$state/whoami" "$state/accounts.json" ;;
  *) exit 2 ;;
esac
EOF

# gh: nobody's logged in, so the GitHub side stays out of it
printf '#!/bin/sh\nexit 1\n' > "$s/bin/gh"

# curl: the bot's DID document and its one Tangled key
cat > "$s/bin/curl" <<'EOF'
#!/usr/bin/env bash
url="${*: -1}"
case "$url" in
  https://plc.directory/did:plc:bot)
    echo '{"service":[{"id":"#other","serviceEndpoint":"https://wrong.test"},{"id":"#atproto_pds","serviceEndpoint":"https://pds.test"}]}' ;;
  "https://pds.test/xrpc/com.atproto.repo.listRecords?repo=did:plc:bot&collection=sh.tangled.publicKey&limit=100")
    printf '{"records":[{"value":{"key":"%s"}}]}\n' "$(cut -d ' ' -f 1-2 "$FAKE_KEY")" ;;
  *) exit 22 ;;
esac
EOF
chmod +x "$s/bin/"*
export PATH="$s/bin:$PATH"

# 1Password: op-ssh-sign is any executable, and its agent is a real ssh-agent
# at the socket path setup.sh links, holding the bot's key
export OP_SSH_SIGN=/usr/bin/true
mkdir -p "$HOME/.1password"
ssh-keygen -q -t ed25519 -N '' -C 'bot signing key' -f "$s/botkey"
export FAKE_KEY="$s/botkey.pub"
eval "$(ssh-agent -a "$HOME/.1password/agent.sock" -s)" >/dev/null
agent_pid="$SSH_AGENT_PID"
SSH_AUTH_SOCK="$HOME/.1password/agent.sock" ssh-add -q "$s/botkey" 2>/dev/null

# my own terminal login
mkdir -p "$HOME/.local/state/tangled"
echo "$me_did me.test" > "$HOME/.local/state/tangled/whoami"

# what the tg-era script left: the Tangled bot for everyone, through TG_*
old="$agents/gitconfig-without-github"
mkdir -p "$agents"
: > "$old"
cat > "$HOME/.claude/settings.json" <<EOF
{"env": {"TG_ACCOUNT": "$bot_did", "TG_PROTOCOL": "https", "GIT_CONFIG_GLOBAL": "$agents/gitconfig", "KEEP": "1"}}
EOF
printf 'profiles = ["personal", "work"]\nactive_profile = "personal"\n' > "$HOME/.clauth/profiles.toml"
printf '[env]\nTG_ACCOUNT = "%s"\nTG_PROTOCOL = "https"\nGIT_CONFIG_GLOBAL = "%s"\n' "$bot_did" "$agents/gitconfig" > "$HOME/.clauth/profiles/personal/config.toml"
printf '[env]\nTG_ACCOUNT = "%s"\nTG_PROTOCOL = "https"\nGIT_CONFIG_GLOBAL = "%s"\nKEEP = "1"\n' "$bot_did" "$old" > "$HOME/.clauth/profiles/work/config.toml"
printf 'model = "x"\n\n[shell_environment_policy.set]\nTG_ACCOUNT = "%s"\nTG_PROTOCOL = "https"\nGIT_CONFIG_GLOBAL = "%s"\n' "$bot_did" "$old" > "$HOME/.codex/config.toml"

# --- helpers ------------------------------------------------------------------

failed=0
check() { local name="$1"; shift; if "$@"; then echo "ok - $name"; else echo "not ok - $name"; failed=1; fi; }
not() { ! "$@"; }
run() { bash "$script" tangled "$@" > "$s/out" 2>&1; echo $? > "$s/status"; }
exited() { [ "$(cat "$s/status")" = "$1" ]; }
said() { grep -qF -- "$1" "$s/out"; }
has() { grep -qF -- "$2" "$1"; }
# settings.json holds nothing but its env block here
claude_has() { has "$HOME/.claude/settings.json" "$1"; }

# --- apply before any login ---------------------------------------------------

run apply
check "apply before login says so and exits 2" exited 2
check "apply before login names the login command" said "config:ai-tangled login"
check "apply takes tg's variables out of Claude Code" not claude_has TG_
check "apply leaves other Claude Code variables alone" claude_has '"KEEP": "1"'
check "apply takes tg's variables out of every clauth profile" not grep -q TG_ "$HOME/.clauth/profiles/personal/config.toml" "$HOME/.clauth/profiles/work/config.toml"
check "work sessions lose the Tangled bot's git config" not has "$HOME/.clauth/profiles/work/config.toml" GIT_CONFIG_GLOBAL
check "work sessions keep their other variables" has "$HOME/.clauth/profiles/work/config.toml" 'KEEP = "1"'
check "Codex loses the Tangled bot entirely" not grep -qE 'TG_|GIT_CONFIG_GLOBAL' "$HOME/.codex/config.toml"
check "Codex keeps the rest of its config" has "$HOME/.codex/config.toml" 'model = "x"'
check "the without-github gitconfig is gone" not test -e "$old"

run apply
check "a second apply has nothing to retire, and doesn't say so" not said "nothing to remove"

# --- login --------------------------------------------------------------------

FAKE_LOGIN_AS="$me_did me.test" run login
check "logging the bot dir in as me fails" exited 1
check "and says it was my own account" said "your own account"
check "and drops that session" not test -e "$auto/accounts.json"
check "and wires nothing" not claude_has TANGLED_STATE_DIR

FAKE_LOGIN_AS="$bot_did bot.test" run login
check "login as the bot applies" exited 0
check "the bot's state dir is private" test "$(stat -f %Lp "$auto" 2>/dev/null || stat -c %a "$auto")" = 700
check "my terminal login is untouched" has "$HOME/.local/state/tangled/whoami" "$me_did me.test"
check "Claude Code gets the bot's state dir" claude_has "\"TANGLED_STATE_DIR\": \"$auto\""
check "Claude Code gets the agents' gitconfig" claude_has "\"GIT_CONFIG_GLOBAL\": \"$agents/gitconfig\""
check "the personal profile gets the state dir" has "$HOME/.clauth/profiles/personal/config.toml" "TANGLED_STATE_DIR = \"$auto\""
check "the work profile doesn't" not has "$HOME/.clauth/profiles/work/config.toml" TANGLED_STATE_DIR
check "Codex doesn't" not has "$HOME/.codex/config.toml" TANGLED_STATE_DIR
check "says who the bot is" said "Claude Code will act as bot.test ($bot_did) on Tangled"
check "finds the bot's key in the agent" said 'sign Tangled commits with "bot signing key"'

# --- the git config the agents get -------------------------------------------

repo="$s/repo"
git init -q "$repo"
git -C "$repo" remote add origin https://tangled.org/bnb.im/thing
agit() { GIT_CONFIG_GLOBAL="$agents/gitconfig" git -C "$repo" "$@"; }
check "agents commit in a Tangled repo as the bot's DID" test "$(agit config user.email)" = "$bot_did"
check "agents sign with the bot's key" test "$(agit config user.signingkey)" = "key::$(cut -d ' ' -f 1-2 "$FAKE_KEY")"
check "agents sign every commit" test "$(agit config commit.gpgsign)" = true
check "knot pushes authenticate through tangled" test "$(agit config --get-urlmatch credential.helper https://knot1.tangled.sh/did:plc:x/thing)" = "!'$s/bin/tangled' git credential"
check "tangled.org asks tangled too" test "$(agit config --get-urlmatch credential.helper https://tangled.org/bnb.im/thing)" = "!'$s/bin/tangled' git credential"
check "SSH remotes go over HTTPS" test "$(agit ls-remote --get-url git@tangled.org:bnb.im/thing)" = "https://tangled.org/bnb.im/thing"
check "nothing else is left from tg" not grep -rq "auth git-credential" "$agents"

# --- status, toggle, remove ---------------------------------------------------

# from inside an agent session, where its variables are already set
TANGLED_STATE_DIR="$auto" GIT_CONFIG_GLOBAL="$agents/gitconfig" run status
check "status shows my terminal account, even run by an agent" said "terminal       me.test ($me_did)"
check "status shows the bot for Claude Code" said "Claude Code    bot.test ($bot_did), except work sessions (clauth's work profile), which are me.test ($me_did)"
check "status shows Codex on my account" said "Codex          me.test ($me_did)"
check "status shows the agents' git identity" said "agents' git    bot.test <$bot_did>"
check "status shows the wiring" said "Tangled: wired"

run toggle
check "toggle off unwires Claude Code" not claude_has TANGLED_STATE_DIR
check "toggle off unwires the profile" not has "$HOME/.clauth/profiles/personal/config.toml" TANGLED_STATE_DIR
check "toggle off takes GIT_CONFIG_GLOBAL with it when GitHub isn't wired" not claude_has GIT_CONFIG_GLOBAL
check "toggle off says who the agents are now" said "agents will act as me.test on tangled"
run apply
check "apply leaves a toggled-off forge alone" not claude_has TANGLED_STATE_DIR
run status
check "status says it's toggled off" said "me.test ($me_did) too - toggled off"
run toggle
check "toggling back wires it again" claude_has TANGLED_STATE_DIR

run remove
check "remove unwires Claude Code" not claude_has TANGLED_STATE_DIR
check "remove deletes the fragments" not test -e "$agents/tangled.gitconfig" -o -e "$agents/tangled-identity.gitconfig" -o -e "$agents/gitconfig"
check "remove keeps the login" test -e "$auto/accounts.json"
check "remove says how to drop the login" said "TANGLED_STATE_DIR=$auto tangled auth logout --all"

exit "$failed"
