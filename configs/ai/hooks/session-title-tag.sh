#!/bin/zsh
# UserPromptSubmit hook: puts a tag at the front of the session title, like
# `zsh session-title-tag.sh personal` for "[personal] start command
# bootstrap". the MARVIN workspaces register it in their own
# .claude/settings.json so their sessions tell apart in the picker and job
# list. Claude Code only applies its AI title while a session has none, and
# writes it during the first turn, so a new session gets the tag on its second
# prompt. tagging any earlier would leave the title as the bare tag.
# a title isn't worth blocking a prompt over, so every failure exits 0.
emulate -L zsh
fail() { print -ru2 -- "session-title-tag couldn't set the title: $1"; exit 0 }
(( $# )) || fail "no tag given"
tag="[$1]"
event=$(cat)
transcript=$(jq -nr 'input | if type == "object" then .transcript_path // "" else error("not an object") end' <<<"$event") ||
  fail "the hook input isn't a JSON object"
[[ -f $transcript && -r $transcript ]] || transcript=/dev/null
# session_title is only a title set by hand, --name or a hook. otherwise take the
# latest AI title, skipping a line that's still being written. jq reads the
# transcript only then, and parses only its ai-title lines
jq -cnR --arg tag "$tag" --slurpfile event /dev/stdin '
  ($event[0].session_title | strings | select(length > 0))
    // ([inputs | select(contains("\"ai-title\"")) | fromjson? | objects | select(.type == "ai-title") | .aiTitle | strings | select(length > 0)] | last)
  | select(. != null and (startswith($tag) | not))
  | {hookSpecificOutput: {hookEventName: "UserPromptSubmit", sessionTitle: "\($tag) \(.)"}}' -- "$transcript" <<<"$event" ||
  fail "jq couldn't build the title"
