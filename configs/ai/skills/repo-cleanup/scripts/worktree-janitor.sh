#!/bin/zsh
# Removes idle worktrees before they pile up. Agents used to end with changes left in their
# worktree, the harness only removes unchanged ones, and by 2026-12-15 localnetwork held 135
# abandoned worktrees (184 GiB). This generalizes that day's one-off cleanup.
#
# A worktree is a target when all of these hold:
# - it's under one of $JANITOR_ROOTS (~/GitHub and ~/tangled, which covers each repo's
#   .claude/worktrees), outside $JANITOR_EXCLUDE (~/GitHub/assistant-ui, my work repos), and
#   isn't a repo's main checkout
# - it isn't locked, and no process has its cwd inside it (lsof -d cwd)
# - nothing in it, nor its HEAD reflog, changed in the last $JANITOR_IDLE_DAYS days (3)
# - no ledger or handoff (.md, .jsonl, .tsv, .txt) under ~/.claude/coordinator or
#   ~/marvin-*/content names its path. so reports should name worktrees, not paste their paths
#
# Merged and clean targets are removed along with their merged branch. every other target is
# archived first, the archive is verified, and then the worktree is reset, cleaned and removed.
# Its branch stays, since a ref costs nothing. Archives go to
# ~/.claude/coordinator/worktree-archive/<date>/<repo>__<name>/: tracked.patch (git diff HEAD
# --binary), untracked.tar, commits.bundle (commits not on the default branch), claude-notes.tar
# (the ignored .claude dir, under 50 MB), README.md, and VERIFIED once `git apply --check`,
# `git bundle verify` and the tar listing all pass. Children go before parents, and a worktree
# that still holds another one is kept. Every action writes one line to janitor.log there.
# Rerunning is safe: a target that's gone is skipped, and an unchanged one reuses its archive.
#
# usage: worktree-janitor.sh [--dry-run]                   act on every target
#        worktree-janitor.sh --clean-generated [--dry-run]  only delete ignored files (git clean -X)
#                                in idle, unlocked worktrees nobody is in, keeping .claude and .env*
#        worktree-janitor.sh --archive <worktree> [--dry-run]   archive one worktree whatever its
#                                age, verify, then reset and clean it (a builder handing back
#                                unfinished work). it refuses what a real run would skip (outside the
#                                roots, excluded, locked, a process inside other than its own session),
#                                and resets only if the worktree still matches the archive
#        worktree-janitor.sh --disk   print "page:" lines when free disk drops under 50 GiB or a
#                                repo's worktrees pass 40 GiB, again hourly, and once when it clears
emulate zsh
setopt pipe_fail extended_glob
umask 077

home=${HOME:A}
roots=(${=JANITOR_ROOTS:-$home/GitHub $home/tangled})
# Work repos (assistant-cloud, appOS, harness-sdk, rupic and the rest of the org) belong to the
# work workspace, and personal sessions never act on them. A work session can set this empty.
excludes=(${=JANITOR_EXCLUDE-$home/GitHub/assistant-ui})
ledgers=(${=JANITOR_LEDGERS:-$home/.claude/coordinator $home/marvin-*/content(N/)})
archive_root=${JANITOR_ARCHIVE:-$home/.claude/coordinator/worktree-archive}
idle_days=${JANITOR_IDLE_DAYS:-3}
now=${JANITOR_NOW:-$(date +%s)}
today=$(date +%F)
log_file=$archive_root/janitor.log
mode=act dry=0 one=''
while (( $# )); do
  case $1 in
    --dry-run) dry=1 ;;
    --clean-generated) mode=generated ;;
    --archive) mode=archive one=${2:-}; shift ;;
    --disk) mode=disk ;;
    *) print -u2 "usage: ${0:t} [--dry-run] [--clean-generated] [--archive <worktree>] [--disk]"; exit 2 ;;
  esac
  shift
done
mkdir -p $archive_root || exit 1

log() { (( dry )) || print -r -- "$(date -u +%FT%TZ) $*" >>$log_file; }
say() { print -r -- "$*"; }
stamp() { date -r $1 +%Y%m%d%H%M.%S 2>/dev/null || date -d @$1 +%Y%m%d%H%M.%S; }

excluded() { local x; for x in $excludes; do [[ $1 == ${x:A} || $1 == ${x:A}/* ]] && return 0; done; return 1; }

# Every worktree of every repo under the roots, minus the excluded ones: parallel arrays, one
# entry per worktree. Excluded repos and worktrees never load, so nothing reports them.
typeset -a W_path W_main W_head W_branch W_flags
load_worktrees() {
  local root repo line main p h b f
  W_path=() W_main=() W_head=() W_branch=() W_flags=()
  for root in $roots; do
    for repo in ${root:A}/*/*(N/); do
      [[ -d $repo/.git ]] && ! excluded $repo || continue
      main=''
      for line in ${(f)"$(git -C $repo worktree list --porcelain 2>/dev/null | awk '
          /^worktree /{ if (p != "") print p "\t" h "\t" b "\t" f; p = substr($0, 10); h = b = f = "" }
          /^HEAD /{ h = $2 } /^branch /{ b = substr($2, 12) } /^locked/{ f = f "locked," }
          /^prunable/{ f = f "prunable," } /^bare/{ f = f "bare," }
          END { if (p != "") print p "\t" h "\t" b "\t" f }')"}; do
        IFS=$'\t' read -r p h b f <<<$line
        [[ -z $main ]] && { main=$p; continue; }
        excluded $p && continue
        W_path+=$p W_main+=$main W_head+=$h W_branch+=$b W_flags+=$f
      done
    done
  done
}

under_roots() { local r; for r in $roots; do [[ $1 == ${r:A}/* ]] && return 0; done; return 1; }

# Process cwds, minus the pids in SELF (filled only by --archive, so a session can archive the
# worktree its own shell sits in).
typeset -A SELF
refresh_cwds() {
  local line pid
  cwds=()
  # from /, so lsof and this subshell don't count as being inside
  for line in ${(f)"$(cd / && lsof -d cwd -Fpn 2>/dev/null)"}; do
    case $line in
      p*) pid=${line#p} ;;
      n*) (( ${+SELF[$pid]} )) || cwds+=${line#n} ;;
    esac
  done
}
live() { local c; for c in $cwds; do [[ $c == $1 || $c == $1/* ]] && return 0; done; return 1; }

# Paths any ledger names, from one grep over all of them. The archive dir is skipped, since its
# READMEs and log name every worktree the janitor touched.
typeset -A NAMED
load_named() {
  local pat=$(mktemp) p
  for p in $W_path; do print -r -- $p; [[ $p == $home/* ]] && print -r -- "~${p#$home}"; done >$pat
  for p in ${(f)"$(grep -rIhoF --include='*.md' --include='*.jsonl' --include='*.tsv' --include='*.txt' \
      --exclude-dir=${archive_root:t} -f $pat $ledgers 2>/dev/null | sort -u)"}; do
    NAMED[$p]=1
  done
  rm -f $pat
}
named() { (( ${+NAMED[$1]} )) || { [[ $1 == $home/* ]] && (( ${+NAMED[~${1#$home}]} )); }; }

# Idle: no file or directory newer than the cutoff, and no commit or checkout since (the HEAD
# reflog; the index is left out because `git status` rewrites it). node_modules and target are
# judged by their own mtime without descending, since walking them takes minutes per worktree.
idle_ref=$(mktemp)
trap 'rm -f $idle_ref' EXIT
touch -t $(stamp $((now - idle_days * 86400))) $idle_ref
idle() {
  local reflog=$(git -C $1 rev-parse --absolute-git-dir 2>/dev/null)/logs/HEAD hit
  [[ -f $reflog && $reflog -nt $idle_ref ]] && return 1
  hit=$(find $1 \( -newer $idle_ref -print -quit \) -o \( \( -name node_modules -o -name target \) -prune \) 2>/dev/null)
  [[ -z $hit ]]
}

default_refs() { # the default branch on origin, plus its local copy when there is one
  local r
  for r in "$(git -C $1 symbolic-ref --short -q refs/remotes/origin/HEAD)" origin/main origin/master main master; do
    [[ -n $r ]] && git -C $1 rev-parse -q --verify $r >/dev/null && { print -r -- $r; break; }
  done
  r=$(git -C $1 symbolic-ref --short -q refs/remotes/origin/HEAD); r=${r:-origin/main}
  git -C $1 rev-parse -q --verify refs/heads/${r#origin/} >/dev/null && print -r -- ${r#origin/}
}
merged() { local r; for r in ${(f)"$(default_refs $1)"}; do git -C $1 merge-base --is-ancestor $2 $r 2>/dev/null && return 0; done; return 1; }
dirty() { [[ -n $(git -C $1 status --porcelain 2>/dev/null) ]]; }

# Registered worktrees inside $1, relative to it, minus ones already removed.
typeset -A GONE
nested() { local p; for p in $W_path; do [[ $p == $1/* && -z ${GONE[$p]:-} && -d $p ]] && print -r -- ${p#$1/}; done; }

# Fingerprint of a worktree's HEAD and uncommitted state, untracked files' contents included, so
# an archive is reused, and a worktree reset, only while nothing in it changed since.
fingerprint() {
  local -a files=(${(0)"$(git -C $1 ls-files --others --exclude-standard -z)"})
  files=(${files:#*/}) # nested repos and worktrees, archived on their own
  { git -C $1 rev-parse HEAD; git -C $1 diff HEAD --binary; print -rN -- $files
    (( $#files )) && git -C $1 hash-object -- $files; } 2>/dev/null | shasum | cut -c1-40
}

# Archives $1 (main checkout $2, head $3) into a new or matching dir, and sets A to it.
archive() {
  local wt=$1 main=$2 head=$3 base rel name day n=1 state ahead=0 idx count
  local -a inside files ex
  base=${${(f)"$(default_refs $main)"}[1]}
  rel=${${wt#*/.claude/worktrees/}:#$wt}; rel=${rel:-${wt:t}}
  name=${main:t}__${rel//\//__}
  day=$archive_root/$today
  state="$head $(fingerprint $wt)"
  A=$day/$name
  while [[ -e $A ]]; do
    [[ -f $A/VERIFIED && "$(<$A/VERIFIED)" == $state ]] && return 0
    A=$day/$name.$((++n))
  done
  mkdir -p $A || return 1
  fail() { say "archive failed for $wt: $1"; rm -rf $A; return 1; }

  git -C $wt diff HEAD --binary >$A/tracked.patch || { fail diff; return 1; }
  [[ -s $A/tracked.patch ]] || rm -f $A/tracked.patch
  inside=(${(f)"$(nested $wt)"})
  files=(${(0)"$(git -C $wt ls-files --others --exclude-standard -z)"})
  for n in $inside; do files=(${files:#$n}); files=(${files:#$n/}); files=(${files:#$n/*}); done
  if (( $#files )); then
    (cd $wt && print -rN -- $files | tar --null -T - -cf $A/untracked.tar) || { fail tar; return 1; }
  fi
  if [[ -d $wt/.claude ]]; then
    ex=(--exclude node_modules --exclude target); for n in $inside; do ex+=(--exclude ./$n); done
    (cd $wt && tar $ex -cf $A/claude-notes.tar ./.claude) 2>/dev/null
    [[ $(du -k $A/claude-notes.tar 2>/dev/null | cut -f1) -lt 51200 ]] || rm -f $A/claude-notes.tar
  fi
  [[ -n $base ]] && ahead=$(git -C $wt rev-list --count $base..HEAD 2>/dev/null)
  if (( ahead > 0 )); then
    git -C $wt bundle create -q $A/commits.bundle $base..HEAD 2>/dev/null || { fail bundle; return 1; }
  fi

  if [[ -f $A/tracked.patch ]]; then
    idx=$(mktemp)
    GIT_INDEX_FILE=$idx git -C $wt read-tree $head && GIT_INDEX_FILE=$idx git -C $wt apply --cached --check $A/tracked.patch
    n=$?; rm -f $idx; (( n == 0 )) || { fail "patch check"; return 1; }
  fi
  if [[ -f $A/commits.bundle ]]; then git -C $main bundle verify -q $A/commits.bundle >/dev/null 2>&1 || { fail "bundle verify"; return 1; }; fi
  if [[ -f $A/untracked.tar ]]; then
    count=$(tar -tf $A/untracked.tar | grep -vc '/$')
    (( count == $#files )) || { fail "tar lists $count of $#files"; return 1; }
  fi

  cat >$A/README.md <<EOF
# $name

- path: $wt
- repo: $main
- branch: ${W_branch_of:-detached} at $head
- archived: $(date -u +%FT%TZ) by ${0:t}

## files here

- tracked.patch: \`git diff HEAD --binary\`, applies on ${head[1,10]} (\`git apply\`)
- untracked.tar: untracked, non-ignored files ($#files)
- commits.bundle: \`$base..HEAD\` ($ahead commits), fetch with \`git fetch <this dir>/commits.bundle HEAD\`
- claude-notes.tar: the ignored .claude dir (agent notes), when under 50 MB

## restore

\`\`\`sh
git -C $main worktree add $wt ${head[1,10]}
git -C $wt apply --index $A/tracked.patch
tar -xf $A/untracked.tar -C $wt
git -C $wt fetch $A/commits.bundle HEAD && git -C $wt merge --ff-only FETCH_HEAD
\`\`\`
EOF
  [[ "$head $(fingerprint $wt)" == $state ]] || { fail "changed while archiving"; return 1; }
  print -r -- $state >$A/VERIFIED
}

# Removes worktree $1 of $2 with git's own check (no --force), so anything left fails loudly.
remove() { git -C $2 worktree remove $1 2>&1 && GONE[$1]=1; }

disk_alarm() {
  local state=$archive_root/.disk-alarm sizes=$archive_root/.worktree-sizes key detail i p first last free_kib repo kib
  local low=${JANITOR_FREE_LOW_GIB:-50} clear_free=${JANITOR_FREE_CLEAR_GIB:-60}
  local high=${JANITOR_WT_HIGH_GIB:-40} clear_wt=${JANITOR_WT_CLEAR_GIB:-30}
  typeset -A was found kib_of
  touch $state
  free_kib=${JANITOR_FREE_KIB:-$(df -k $home | awk 'NR == 2 { print $4 }')}
  # du over 180 GiB of worktrees takes minutes, so sizes are measured at most hourly.
  local -a fresh=($sizes(N.Lk+0ms-${JANITOR_DU_EVERY:-3600}))
  if (( ! $#fresh )); then
    load_worktrees
    for i in {1..$#W_path}; do
      [[ -d $W_path[i] ]] && under_roots $W_path[i] || continue
      # a worktree nested in another is already in that one's du
      for p in $W_path; do [[ $W_path[i] == $p/* ]] && continue 2; done
      kib_of[$W_main[i]]=$(( ${kib_of[$W_main[i]]:-0} + $(du -sk $W_path[i] 2>/dev/null | cut -f1) ))
    done
    for repo kib in ${(kv)kib_of}; do print -r -- "$repo"$'\t'"$kib"; done >$sizes.tmp && mv $sizes.tmp $sizes
  fi
  for key first last in ${=${(f)"$(<$state)"}}; do was[$key]="$first $last"; done
  if (( free_kib < low * 1048576 )) || { (( ${+was[disk]} )) && (( free_kib < clear_free * 1048576 )); }; then
    found[disk]="$((free_kib / 1048576)) GiB free (pages under $low, clears at $clear_free)"
  fi
  while IFS=$'\t' read -r repo kib; do
    [[ -n $repo ]] || continue
    key=wt:${repo//[[:space:]]/_}
    if (( kib > high * 1048576 )) || { (( ${+was[$key]} )) && (( kib > clear_wt * 1048576 )); }; then
      found[$key]="${repo/#$home/~} worktrees hold $((kib / 1048576)) GiB (pages over $high, clears under $clear_wt)"
    fi
  done <$sizes
  : >$state.new
  for key detail in ${(kv)found}; do
    if (( ${+was[$key]} )); then
      first=${was[$key]% *} last=${was[$key]#* }
      (( now - last >= 3600 )) && { say "page: still: $detail"; last=$now; }
    else
      say "page: $detail"; first=$now last=$now
    fi
    print -r -- "$key $first $last" >>$state.new
  done
  for key in ${(k)was}; do
    (( ${+found[$key]} )) || say "page: cleared: ${key/#wt:/worktrees of } after $(((now - ${was[$key]% *}) / 60)) min"
  done
  mv $state.new $state
}

if [[ $mode == disk ]]; then disk_alarm; exit 0; fi

if [[ $mode == archive ]]; then
  [[ -d $one ]] || { say "no such worktree: $one"; exit 2; }
  one=${one:A}
  load_worktrees
  # the same gates as a real run, minus idleness and ledgers, since its owner is handing it back
  i=${W_path[(Ie)$one]}
  (( i )) && under_roots $one || { say "refusing $one: not a linked worktree under ${(j:, :)roots} outside ${(j:, :)excludes}"; exit 2; }
  [[ $W_flags[i] != *locked* ]] || { say "refusing $one: locked"; exit 2; }
  # this shell and the session that started it may sit inside; anything else may not
  for (( p = $$; p > 1 && ! ${+SELF[$p]}; )); do SELF[$p]=1; p=$(ps -o ppid= -p $p 2>/dev/null); p=${p// /}; p=${p:-1}; done
  refresh_cwds
  ! live $one || { say "refusing $one: process inside"; exit 2; }
  main=$W_main[i] head=$(git -C $one rev-parse HEAD) W_branch_of=$(git -C $one symbolic-ref --short -q HEAD)
  if ! dirty $one && merged $main $head; then say "nothing to archive in $one: clean and merged"; exit 0; fi
  (( dry )) && { say "would archive $one, then reset and clean it"; exit 0; }
  archive $one $main $head || exit 1
  refresh_cwds
  if live $one || [[ "$(<$A/VERIFIED)" != "$head $(fingerprint $one)" ]]; then
    say "archived to $A, but left $one alone: changed or in use since archiving"; exit 1
  fi
  git -C $one reset -q --hard HEAD && git -C $one clean -fdq || { say "archived to $A, but reset or clean failed"; exit 1; }
  log archived $one to $A, reset and cleaned
  say "archived $one to $A, then reset and cleaned it"
  exit 0
fi

# Real runs take a lock, so an hourly run can't overlap a slow one.
if (( ! dry )); then
  mkdir $archive_root/.janitor.lock 2>/dev/null || { say "another janitor run holds $archive_root/.janitor.lock"; exit 1; }
  trap 'rm -f $idle_ref; rmdir $archive_root/.janitor.lock 2>/dev/null' EXIT
fi

load_worktrees
refresh_cwds
load_named
typeset -A count
failed=0
verb() { (( dry )) && print -r -- "would $1" || print -r -- "$2"; }
# Children before parents: longest path first.
order=(${(f)"$(for i in {1..$#W_path}; do print -r -- "${#W_path[i]} $i"; done | sort -rn | cut -d' ' -f2)"})
# Survey everything before acting, since removing a child touches its parent's directories.
typeset -A WHY
for i in $order; do
  wt=$W_path[i] flags=$W_flags[i]
  if ! under_roots $wt || [[ $flags == *bare* ]]; then WHY[$i]=skip
  elif [[ $flags == *prunable* ]]; then WHY[$i]=prune
  elif [[ $flags == *locked* ]]; then WHY[$i]=locked
  elif live $wt; then WHY[$i]="process inside"
  elif [[ $mode == act ]] && named $wt; then WHY[$i]="named in a ledger"
  elif ! idle $wt; then WHY[$i]="changed in the last $idle_days days"
  else WHY[$i]=''
  fi
done
for i in $order; do
  wt=$W_path[i] main=$W_main[i] head=$W_head[i] W_branch_of=$W_branch[i] why=$WHY[$i]
  [[ $why == skip ]] && continue
  if [[ $why == prune ]]; then
    say "$(verb prune pruned) $wt: directory is gone"
    (( dry )) || { git -C $main worktree prune && log pruned $wt; }
    GONE[$wt]=1; count[prune]=$((${count[prune]:-0} + 1)); continue
  fi
  # someone else may remove it while a slow survey runs
  [[ -d $wt ]] || { say "gone $wt"; continue; }
  [[ -z $why && -n $(nested $wt) ]] && why="holds worktree $(nested $wt | head -1)"
  if [[ -n $why ]]; then say "keep $wt: $why"; count[keep]=$((${count[keep]:-0} + 1)); continue; fi

  if [[ $mode == generated ]]; then
    # -e un-ignores them for this run; pathspec excludes don't stop -d taking a whole ignored dir
    spec=(-e '!.claude/' -e '!.env*')
    n=$(git -C $wt clean -X -d -n $spec | wc -l | tr -d ' ')
    (( n )) || continue
    if (( dry )); then say "would clean $n ignored paths in $wt"
    elif git -C $wt clean -X -d -f -q $spec; then say "cleaned $n ignored paths in $wt"; log cleaned-generated $wt $n paths
    else say "clean failed in $wt"; failed=1; fi
    count[clean]=$((${count[clean]:-0} + 1)); continue
  fi

  if ! dirty $wt && merged $main $head; then
    say "$(verb remove removed) $wt (merged${W_branch_of:+, branch $W_branch_of})"
    count[remove]=$((${count[remove]:-0} + 1))
    (( dry )) && { GONE[$wt]=1; continue; }
    refresh_cwds
    if live $wt || ! out=$(remove $wt $main); then say "skipped $wt: ${out:-process inside}"; failed=1; continue; fi
    log removed $wt
    # git lets a branch be checked out in one worktree only, so the one just removed was it.
    # The ref must still sit where it was judged merged, and default branches always stay.
    b=$W_branch_of defaults=(${(f)"$(default_refs $main)"})
    if [[ -n $b && ${defaults[(Ie)$b]} -eq 0 && $(git -C $main rev-parse -q --verify refs/heads/$b) == $head ]]; then
      git -C $main branch -D -q $b && { log deleted-branch $b in $main; say "deleted branch $b"; }
    fi
    continue
  fi

  count[archive]=$((${count[archive]:-0} + 1))
  if (( dry )); then
    say "would archive and remove $wt ($(git -C $wt status --porcelain | wc -l | tr -d ' ') changed paths${W_branch_of:+, branch $W_branch_of kept})"
    GONE[$wt]=1; continue
  fi
  archive $wt $main $head || { failed=1; continue; }
  refresh_cwds
  if live $wt || [[ "$(<$A/VERIFIED)" != "$head $(fingerprint $wt)" ]]; then
    say "skipped $wt: changed or in use since archiving"; failed=1; continue
  fi
  if ! { git -C $wt reset -q --hard HEAD && git -C $wt clean -fdq && out=$(remove $wt $main); }; then
    say "skipped $wt after archiving to $A: ${out:-reset or clean failed}"; failed=1; continue
  fi
  log archived $wt to $A and removed it
  say "archived $wt to $A and removed it"
done
summary=()
for k in remove archive prune clean keep; do (( ${count[$k]:-0} )) && summary+="$k ${count[$k]}"; done
say "${${dry:#0}:+dry run: }${(j:, :)summary:-nothing to do}"
exit $failed
