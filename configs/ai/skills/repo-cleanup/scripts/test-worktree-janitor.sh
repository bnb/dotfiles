#!/bin/zsh
# Tests for worktree-janitor.sh: zsh test-worktree-janitor.sh
# Builds a throwaway repo with an origin and one worktree per case (merged, dirty, unpushed,
# locked, recent, live cwd, named in a ledger, nested, outside the roots, a work repo), backdates them, and
# checks what the janitor does to each. JANITOR_SCRIPT points it at another copy of the script
# (the break checks use that). Nothing outside the temp dir is read or written.
emulate zsh
script=${JANITOR_SCRIPT:-${0:A:h}/worktree-janitor.sh}
s=$(cd "$(mktemp -d)" && pwd -P)
sleeper=''
trap '[[ -n $sleeper ]] && kill $sleeper 2>/dev/null; rm -rf $s' EXIT
export GIT_CONFIG_GLOBAL=$s/gitconfig GIT_CONFIG_NOSYSTEM=1
git config --global user.name test; git config --global user.email test@example.com
git config --global init.defaultBranch main; git config --global commit.gpgsign false
git config --global core.excludesFile $s/excludes
print '.claude/' >$s/excludes
export JANITOR_ROOTS=$s/GitHub JANITOR_LEDGERS=$s/ledgers JANITOR_ARCHIVE=$s/ledgers/worktree-archive
# HOME is the temp dir, so the default exclude (~/GitHub/assistant-ui, my work repos) applies
export HOME=$s; unset JANITOR_EXCLUDE

failed=0
check() { local name=$1; shift; if "$@"; then print "ok - $name"; else print "not ok - $name"; failed=1; fi; }
not() { ! "$@"; }
quiet() { "$@" >/dev/null 2>&1; }
said() { grep -qF -- "$1" $s/out; }
run() { "$script" "$@" >$s/out 2>&1; }
logs() { wc -l <$s/ledgers/worktree-archive/janitor.log 2>/dev/null | tr -d ' ' || print 0; }

repo=$s/GitHub/org/repo wts=$s/GitHub/org/repo/.claude/worktrees
git init -q --bare $s/origin.git
git clone -q $s/origin.git $repo 2>/dev/null
print 'node_modules/\n.env*' >$repo/.gitignore; print one >$repo/a.txt
git -C $repo add -A; git -C $repo commit -qm init; git -C $repo push -q origin main
add() { git -C $repo worktree add -q $wts/$1 -b bnb/$1 origin/main 2>/dev/null; }
dirty() { print change >>$wts/$1/a.txt; print new >$wts/$1/new.txt; }

add merged; print m >$wts/merged/m.txt; git -C $wts/merged add -A; git -C $wts/merged commit -qm merged
git -C $repo merge -q --no-ff bnb/merged -m 'merge merged'; git -C $repo push -q origin main
add dirty; dirty dirty
mkdir -p $wts/dirty/node_modules $wts/dirty/.claude; print gen >$wts/dirty/node_modules/x.js
print notes >$wts/dirty/.claude/notes.md; print 'KEY=1' >$wts/dirty/.env.local
add unpushed
for n in 1 2; do print $n >$wts/unpushed/u$n.txt; git -C $wts/unpushed add -A; git -C $wts/unpushed commit -qm u$n; done
for c in locked recent live ledger; do add $c; dirty $c; done
mkdir -p $wts/live/node_modules; print gen >$wts/live/node_modules/x.js
git -C $repo worktree lock $wts/locked
mkdir -p $s/ledgers/worktree-archive
print "handoff: picking up $wts/ledger next" >$s/ledgers/ledger.md
# the janitor's own archive names worktrees too, and must not count as a ledger
print "path: $wts/dirty" >$s/ledgers/worktree-archive/README.md
add outer; dirty outer
add holder; dirty holder
git -C $repo worktree add -q $wts/holder/.claude/worktrees/held -b bnb/held origin/main; git -C $repo worktree lock $wts/holder/.claude/worktrees/held
git -C $repo worktree add -q $wts/outer/.claude/worktrees/inner -b bnb/inner origin/main; dirty outer/.claude/worktrees/inner
git -C $repo worktree add -q $s/elsewhere -b bnb/elsewhere origin/main; print new >$s/elsewhere/new.txt
# work repos are excluded: one whole repo, and a personal repo's worktree placed under the work dir
git clone -q $s/origin.git $s/GitHub/assistant-ui/repo 2>/dev/null
git -C $s/GitHub/assistant-ui/repo worktree add -q $s/GitHub/assistant-ui/repo/.claude/worktrees/wip -b bnb/wip origin/main; print new >$s/GitHub/assistant-ui/repo/.claude/worktrees/wip/new.txt
git -C $repo worktree add -q $s/GitHub/assistant-ui/stray -b bnb/stray origin/main; print new >$s/GitHub/assistant-ui/stray/new.txt
git -C $s/GitHub/assistant-ui/repo worktree add -q $s/GitHub/org/work-wt -b bnb/work-wt origin/main; print new >$s/GitHub/org/work-wt/new.txt

backdate() {
  find $s/GitHub $s/elsewhere $repo/.git -exec touch -h -t 202001010000 {} +
  print fresh >$wts/recent/fresh.txt
}
backdate
(cd $wts/live && exec sleep 600) &
sleeper=$!
sleep 1

# dry run: says what it would do and changes nothing
before=$(cd $s && find GitHub elsewhere ledgers -print | sort | shasum)
run --dry-run
check "dry run exits 0" [ $? = 0 ]
check "dry run lists the merged worktree for removal" said "would remove $wts/merged (merged, branch bnb/merged)"
check "dry run lists the dirty worktree for archiving" said "would archive and remove $wts/dirty"
check "dry run lists the unpushed worktree for archiving" said "would archive and remove $wts/unpushed"
check "dry run keeps the locked worktree" said "keep $wts/locked: locked"
check "dry run keeps the recent worktree" said "keep $wts/recent: changed in the last 3 days"
check "dry run keeps the worktree with a live cwd" said "keep $wts/live: process inside"
check "dry run keeps the worktree a ledger names" said "keep $wts/ledger: named in a ledger"
check "dry run takes the nested worktree before its parent" said "would archive and remove $wts/outer/.claude/worktrees/inner"
check "dry run then takes the parent" said "would archive and remove $wts/outer ("
check "dry run keeps a parent that holds a kept worktree" said "keep $wts/holder: holds worktree .claude/worktrees/held"
check "dry run leaves worktrees outside the roots alone" not said elsewhere
check "dry run never lists a work repo" not said /GitHub/assistant-ui/
check "dry run never lists a work repo's worktree kept elsewhere" not said work-wt
check "dry run never lists the main checkout" not grep -qE " $repo(:| |\$)" $s/out
check "dry run changes nothing" [ "$(cd $s && find GitHub elsewhere ledgers -print | sort | shasum)" = "$before" ]
check "dry run writes no log" [ ! -e $s/ledgers/worktree-archive/janitor.log ]

# --clean-generated: ignored files only, in idle worktrees nobody is in
run --clean-generated
check "clean-generated deletes ignored build output" [ ! -e $wts/dirty/node_modules ]
check "clean-generated keeps .claude notes" [ -f $wts/dirty/.claude/notes.md ]
check "clean-generated keeps .env files" [ -f $wts/dirty/.env.local ]
check "clean-generated keeps untracked work" [ -f $wts/dirty/new.txt ]
check "clean-generated skips a worktree with a live cwd" [ -f $wts/live/node_modules/x.js ]
check "clean-generated removes no worktree" [ -d $wts/dirty -a -d $wts/merged ]
check "clean-generated logs each worktree it cleaned" [ "$(logs)" = 1 ]

# the real run
backdate
mkdir -p $wts/dirty/node_modules; print gen >$wts/dirty/node_modules/x.js; touch -t 202001010000 $wts/dirty $wts/dirty/node_modules{,/x.js}
l0=$(logs)
run
check "real run exits 0" [ $? = 0 ]
check "merged worktree removed" [ ! -e $wts/merged ]
check "merged branch deleted" not quiet git -C $repo rev-parse -q --verify refs/heads/bnb/merged
a=($s/ledgers/worktree-archive/$(date +%F)/repo__dirty(N))
check "dirty worktree archived" [ -n "$a" ]
check "dirty archive verified" [ -f $a/VERIFIED ]
check "dirty archive has the tracked change" grep -q '^+change' $a/tracked.patch
check "dirty archive has the untracked file" [ "$(tar -tf $a/untracked.tar 2>/dev/null)" = new.txt ]
check "dirty archive has the .claude notes" quiet tar -tf $a/claude-notes.tar ./.claude/notes.md
check "dirty worktree removed after archiving" [ ! -e $wts/dirty ]
check "dirty branch kept" quiet git -C $repo rev-parse -q --verify refs/heads/bnb/dirty
u=$s/ledgers/worktree-archive/$(date +%F)/repo__unpushed
check "unpushed commits bundled" quiet git -C $repo bundle verify -q $u/commits.bundle
git clone -q $s/origin.git $s/restore 2>/dev/null; git -C $s/restore fetch -q $u/commits.bundle HEAD 2>/dev/null
check "bundle restores both commits on a fresh clone" [ "$(git -C $s/restore rev-list --count origin/main..FETCH_HEAD 2>/dev/null)" = 2 ]
check "unpushed worktree removed" [ ! -e $wts/unpushed ]
check "unpushed branch kept" quiet git -C $repo rev-parse -q --verify refs/heads/bnb/unpushed
check "locked worktree kept" [ -f $wts/locked/new.txt ]
check "recent worktree kept" [ -f $wts/recent/new.txt ]
check "worktree with a live cwd kept" [ -f $wts/live/new.txt ]
check "worktree named in a ledger kept" [ -f $wts/ledger/new.txt ]
day=$s/ledgers/worktree-archive/$(date +%F)
check "nested and parent both archived and removed" [ ! -e $wts/outer -a -f $day/repo__outer__.claude__worktrees__inner/VERIFIED -a -f $day/repo__outer/VERIFIED ]
check "parent holding a locked worktree kept" [ -f $wts/holder/new.txt -a -d $wts/holder/.claude/worktrees/held ]
check "worktree outside the roots untouched" [ -f $s/elsewhere/new.txt ]
check "work repo worktrees untouched" [ -f $s/GitHub/org/work-wt/new.txt -a -f $s/GitHub/assistant-ui/repo/.claude/worktrees/wip/new.txt -a -f $s/GitHub/assistant-ui/stray/new.txt ]
check "main checkout untouched" [ -f $repo/a.txt -a "$(git -C $repo status --porcelain)" = "" ]
check "one log line per action" [ $(($(logs) - l0)) = 6 ]

# idempotent: a second run finds nothing new
n=$(ls $s/ledgers/worktree-archive/$(date +%F) | wc -l)
run
check "second run exits 0" [ $? = 0 ]
check "second run archives nothing new" [ "$(ls $s/ledgers/worktree-archive/$(date +%F) | wc -l)" = $n ]
check "second run logs nothing" [ $(($(logs) - l0)) = 6 ]

# --archive: a builder handing back unfinished work, whatever its age
run --archive $wts/recent
check "--archive exits 0" [ $? = 0 ]
check "--archive leaves the worktree clean" [ -z "$(git -C $wts/recent status --porcelain)" ]
check "--archive keeps the worktree" [ -d $wts/recent ]
check "--archive verified the archive" [ -f $s/ledgers/worktree-archive/$(date +%F)/repo__recent/VERIFIED ]

# --archive keeps the real run's gates, except that its own session may sit inside
run --archive $wts/locked
check "--archive refuses a locked worktree" [ -f $wts/locked/new.txt ]
run --archive $wts/live
check "--archive refuses a worktree with a live cwd" [ -f $wts/live/new.txt ]
run --archive $s/elsewhere
check "--archive refuses a worktree outside the roots" [ -f $s/elsewhere/new.txt ]
run --archive $s/GitHub/assistant-ui/stray
check "--archive refuses a worktree under a work repo dir" [ -f $s/GitHub/assistant-ui/stray/new.txt ]
run --archive $wts/ledger --dry-run
check "--archive --dry-run changes nothing" [ -f $wts/ledger/new.txt ]
(cd $wts/ledger && "$script" --archive $wts/ledger >$s/out 2>&1)
check "--archive works from inside the worktree it archives" [ -z "$(git -C $wts/ledger status --porcelain)" ]

# an untracked file edited after an earlier archive gets a new archive before it's cleaned
print v1 >$wts/recent/u.txt; run --archive $wts/recent
print v2 >$wts/recent/u.txt; run --archive $wts/recent
kept_v2() { local d; for d in $s/ledgers/worktree-archive/$(date +%F)/repo__recent*(N); do [[ "$(tar -xOf $d/untracked.tar u.txt 2>/dev/null)" == v2 ]] && return 0; done; return 1; }
check "--archive saves an untracked file's new contents" kept_v2

# --disk: pages on start, hourly while it lasts, once on clear, with hysteresis
now=$(date +%s)
disk() { JANITOR_NOW=$((now + $1)) JANITOR_FREE_KIB=$(($2 * 1048576)) JANITOR_WT_HIGH_GIB=$3 JANITOR_WT_CLEAR_GIB=$4 "$script" --disk >$s/out 2>&1; }
disk 0 40 1000 1000
check "low disk pages" said "page: 40 GiB free"
disk 60 40 1000 1000
check "low disk doesn't repeat within the hour" [ ! -s $s/out ]
disk 3700 40 1000 1000
check "low disk repeats hourly" said "page: still: 40 GiB free"
disk 3760 55 1000 1000
check "between the thresholds stays quiet" [ ! -s $s/out ]
disk 3820 65 1000 1000
check "back over the clear threshold clears" said "page: cleared: disk"
disk 3880 100 0.000001 0.0000005
check "worktrees over budget page" said "worktrees hold"
check "the disk alarm never sizes a work repo" not said assistant-ui
disk 3940 100 1000 0.0000005
check "worktrees between the thresholds stay quiet" [ ! -s $s/out ]
disk 4000 100 1000 1000
check "worktrees under the clear threshold clear" said "page: cleared: worktrees of"

exit $failed
