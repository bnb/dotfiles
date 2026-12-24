#!/bin/zsh
# Tests for session-title-tag.sh as Claude Code runs it: zsh test-session-title-tag.sh
# TITLE_HOOK points it at another copy of the hook (the break checks use that). Nothing outside
# the temp dir is read or written.
emulate zsh
hook=${TITLE_HOOK:-${0:A:h:h}/session-title-tag.sh}
s=$(mktemp -d)
trap 'rm -rf $s' EXIT

failed=0
check() { local name=$1; shift; if "$@"; then print "ok - $name"; else print "not ok - $name"; failed=1; fi; }
ai() { print -r -- "{\"type\":\"ai-title\",\"aiTitle\":$(jq -n --arg t "$1" '$t'),\"sessionId\":\"s\"}"; }
# run <tag> <event json>: the hook's stdout and stderr land in $s, its exit code in $code
run() { zsh $hook $1 <<<$2 >$s/out 2>$s/err; code=$? }
event() { jq -nc --arg t "$1" --arg p $s/transcript.jsonl '{hook_event_name: "UserPromptSubmit", transcript_path: $p, prompt: "hi"} + if $t == "" then {} else {session_title: $t} end'; }
title() { [[ $(jq -r '.hookSpecificOutput.sessionTitle' $s/out 2>/dev/null) == "$1" ]]; }
untitled() { [[ ! -s $s/out && $code == 0 ]]; }
silent() { untitled && [[ ! -s $s/err ]]; }

{ print '{"type":"user"}'; ai "first guess"; ai "start command bootstrap"; } >$s/transcript.jsonl
run personal "$(event '')"
check "tags the latest AI title" title "[personal] start command bootstrap"
check "exits 0 with a title" [ $code = 0 ]
check "says it's a UserPromptSubmit result" [ "$(jq -r .hookSpecificOutput.hookEventName $s/out)" = UserPromptSubmit ]

run work "$(event 'my rename')"
check "tags a title set by hand over the AI one" title "[work] my rename"
run personal "$(jq -nc --arg p $s/transcript.jsonl '{transcript_path: $p, session_title: ""}')"
check "an empty session_title falls back to the AI title" title "[personal] start command bootstrap"

run personal "$(event '[personal] already')"
check "leaves a tagged title alone" silent

ai "[personal] done" >$s/transcript.jsonl
run personal "$(event '')"
check "leaves a tagged AI title alone" silent
run 'we [ird] *' "$(event '')"
check "matches the tag literally, brackets and globs included" title "[we [ird] *] [personal] done"

print '{"type":"user"}' >$s/transcript.jsonl
run personal "$(event '')"
check "waits for a title" silent

odd='café "quoted" \ back $HOME `x` ✓ 日本'
ai $odd >$s/transcript.jsonl
run personal "$(event '')"
check "keeps quotes, backslashes, \$ and unicode as they are" title "[personal] $odd"

{ ai good; print '{"type":"ai-title","aiTitle":'; print '{"type":"user","text":"\"ai-title\" in passing"}'; } >$s/transcript.jsonl
run personal "$(event '')"
check "skips a half-written line and lines that only mention ai-title" title "[personal] good"

run personal "$(jq -nc '{transcript_path: "/nonexistent/transcript.jsonl"}')"
check "a missing transcript means no title yet" silent
run personal '{"prompt":"hi"}'
check "no transcript path means no title yet" silent

ai good >$s/transcript.jsonl
# built by hand: a 2 MB argument is over ARG_MAX, which is why the hook takes the event on stdin
run personal "{\"transcript_path\":\"$s/transcript.jsonl\",\"prompt\":\"${(l:2000000::x:)}\"}"
check "a 2 MB prompt still gets a title" title "[personal] good"

run personal 'not json'
check "bad input never blocks the prompt" [ $code = 0 ]
check "bad input says why" grep -qF "couldn't set the title" $s/err
run personal '[1, 2]'
check "a non-object input says why" grep -qF "isn't a JSON object" $s/err
zsh $hook <<<"$(event '')" >$s/out 2>$s/err; code=$?
check "no tag never blocks the prompt" untitled
check "no tag says why" grep -qF "no tag given" $s/err

exit $failed
