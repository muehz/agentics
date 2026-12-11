# Base and Remote Resolver — Bash Procedure

Bash implementation of the resolver defined in [base-and-remote.md](base-and-remote.md#how-to-call-it).

## Bash procedure

```bash
named_base=''
named_source='user'
named_base_remote=''
named_push_remote=''
(
  # The caller's error options must not end the block early, and nothing set here outlives the subshell.
  set +e +u
  set +o pipefail
  export GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never GH_PROMPT_DISABLED=1

  lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

  # Prints the default branch of a remote name or URL, or nothing when it cannot be read.
  default_of() {
    local line
    line=$(git ls-remote --symref "$1" HEAD 2>/dev/null | head -n 1) || true
    case "$line" in
      "ref: refs/heads/"*)
        line=${line#ref: refs/heads/}
        printf '%s\n' "${line%%[[:space:]]*}"
        return 0
        ;;
    esac
    line=$(git symbolic-ref --quiet "refs/remotes/$1/HEAD" 2>/dev/null) || return 0
    printf '%s\n' "${line#"refs/remotes/$1/"}"
  }

  # Prints the remote whose host repository is "$1", or nothing.
  remote_of() {
    local index=0 want name
    want=$(lower "$1")
    for name in "${remotes[@]}"; do
      if [ -n "${fulls[$index]}" ] && [ "$(lower "${fulls[$index]}")" = "$want" ]; then
        printf '%s\n' "$name"
        return 0
      fi
      index=$((index + 1))
    done
  }

  add_protected() {
    local have
    [ -n "$1" ] || return 0
    for have in "${protected[@]}"; do
      [ "$have" = "$1" ] && return 0
    done
    protected+=("$1")
  }

  remotes=()
  while IFS= read -r line; do
    [ -n "$line" ] && remotes+=("$line")
  done <<<"$(git remote)"
  count=${#remotes[@]}
  branch=$(git branch --show-current 2>/dev/null)

  url_form='^(https?|ssh|git)://([^/@]*@)?([^/:]+)(:[0-9]+)?/(.+)$'
  scp_form='^([^/@:]+@)?([^/@:][^/@:]+):(.+)$'
  urls=() hosts=() repos=() defaults=() fulls=() parents=() parent_urls=()
  remote_list=
  for remote in "${remotes[@]}"; do
    url=$(git remote get-url "$remote" 2>/dev/null)
    host_name='' repo=''
    if [[ $url =~ $url_form ]]; then
      host_name=${BASH_REMATCH[3]} repo=${BASH_REMATCH[5]}
    elif [[ $url != *://* && $url =~ $scp_form ]]; then
      host_name=${BASH_REMATCH[2]} repo=${BASH_REMATCH[3]}
    fi
    repo=${repo#/}
    repo=${repo%/}
    repo=${repo%.git}
    host_name=$(lower "$host_name")
    default_branch=$(default_of "$remote")
    urls+=("$url") hosts+=("$host_name") repos+=("$repo") defaults+=("$default_branch")
    fulls+=('') parents+=('') parent_urls+=('')
    remote_list=${remote_list:+$remote_list, }$remote
  done

  push_remote='' push_source=none push_ask=''
  if [ -z "$named_push_remote" ]; then
    [ -n "$branch" ] && push_remote=$(git config --get "branch.${branch}.pushRemote" || true)
    [ -n "$push_remote" ] || push_remote=$(git config --get remote.pushDefault || true)
  fi
  if [ -n "$named_push_remote" ]; then
    push_remote=$named_push_remote push_source=user
  elif [ -n "$push_remote" ]; then
    push_source=push-config
  else
    [ -n "$branch" ] && push_remote=$(git config --get "branch.${branch}.remote" || true)
    [ "$push_remote" = . ] && push_remote=''
    if [ -n "$push_remote" ]; then
      push_source=upstream
    elif [ "$count" -eq 1 ]; then
      push_remote=${remotes[0]} push_source=only-remote
    elif [ "$count" -eq 0 ]; then
      push_remote=none
    else
      push_remote=unresolved push_ask=1
    fi
  fi

  gh_host='' host_note='' missed='' any_host='' tried=' '
  for host_name in "${hosts[@]}"; do
    [ -n "$host_name" ] && any_host=1
  done
  if [ "$count" -eq 0 ]; then
    host_note='no remote'
  elif [ -z "$any_host" ]; then
    host_note='no remote is on a GitHub host'
  elif ! command -v gh >/dev/null 2>&1; then
    host_note='gh is not installed'
  else
    for host_name in "${hosts[@]}"; do
      [ -n "$host_name" ] || continue
      case "$tried" in *" $host_name "*) continue ;; esac
      tried="$tried$host_name "
      if gh auth status --hostname "$host_name" >/dev/null 2>&1; then
        gh_host=$host_name
        break
      fi
    done
    [ -n "$gh_host" ] || host_note='gh is not signed in to the host of any remote'
  fi

  pr_repo='' pr_base='' host_protected='' parent_failed=''
  if [ -n "$gh_host" ]; then
    index=0
    for remote in "${remotes[@]}"; do
      if [ "${hosts[$index]}" = "$gh_host" ] && [ -n "${repos[$index]}" ]; then
        fulls[$index]=${repos[$index]}
        if out=$(gh api --hostname "$gh_host" "repos/${repos[$index]}" --jq '[.full_name, .parent.full_name, .parent.clone_url, .parent.ssh_url] | @tsv' 2>/dev/null); then
          IFS=$'\t' read -r full parent parent_https parent_ssh <<<"${out%$'\r'}"
          [ -n "$full" ] && fulls[$index]=$full
          parents[$index]=$parent
          case "${urls[$index]}" in
            http://* | https://*) parent_urls[$index]=$parent_https ;;
            *) parent_urls[$index]=$parent_ssh ;;
          esac
        else
          parent_failed=1
        fi
      fi
      index=$((index + 1))
    done
    [ -n "$parent_failed" ] && missed='fork parent'

    if [ -n "$branch" ]; then
      seen='|' pr_failed=''
      for base in "${parents[@]}" "${fulls[@]}"; do
        [ -n "$base" ] || continue
        for full in "${fulls[@]}"; do
          [ -n "$full" ] || continue
          head_ref="${full%%/*}:${branch}"
          case "$seen" in *"|$base $head_ref|"*) continue ;; esac
          seen="$seen$base $head_ref|"
          if out=$(gh api --hostname "$gh_host" --method GET "repos/$base/pulls" -f state=open -f "head=$head_ref" --jq '.[0] | select(. != null) | [.base.repo.full_name, .base.ref] | @tsv' 2>/dev/null); then
            if [ -n "$out" ]; then
              IFS=$'\t' read -r pr_repo pr_base <<<"${out%$'\r'}"
              break 2
            fi
          else
            pr_failed=1
          fi
        done
      done
      if [ -z "$pr_repo" ] && [ -n "$pr_failed" ]; then
        missed=${missed:+$missed, }'pull request base'
      fi
    fi

    seen='|' protection_failed=''
    for full in "${fulls[@]}" "${parents[@]}"; do
      [ -n "$full" ] || continue
      case "$seen" in *"|$full|"*) continue ;; esac
      seen="$seen$full|"
      if out=$(gh api --hostname "$gh_host" --paginate --method GET "repos/$full/branches" -f protected=true -f per_page=100 --jq '.[].name' 2>/dev/null); then
        host_protected="$host_protected$out"$'\n'
      else
        protection_failed=1
      fi
    done
    [ -n "$protection_failed" ] && missed=${missed:+$missed, }'branch protection'
    [ -n "$missed" ] && host_note='gh could not read every source'
  else
    missed='pull request base, fork parent, branch protection'
  fi

  # base_kind is name, url, none or unresolved.
  base_remote=$named_base_remote base_source=none base_kind=''
  [ -n "$base_remote" ] && base_source=user base_kind=name
  if [ -z "$base_remote" ] && [ -n "$pr_repo" ]; then
    base_remote=$(remote_of "$pr_repo")
    [ -n "$base_remote" ] && base_source=pull-request base_kind=name
  fi
  if [ -z "$base_remote" ]; then
    index=0
    for remote in "${remotes[@]}"; do
      if [ -n "${parents[$index]}" ]; then
        base_remote=$(remote_of "${parents[$index]}") base_source=host-parent base_kind=name
        if [ -z "$base_remote" ]; then
          base_remote=${parent_urls[$index]} base_kind=url
        fi
        break
      fi
      index=$((index + 1))
    done
  fi
  if [ -z "$base_remote" ]; then
    base_source=none
    if [ "$count" -eq 1 ]; then
      base_remote=${remotes[0]} base_source=only-remote base_kind=name
    elif [ "$count" -eq 0 ]; then
      base_remote=none base_kind=none
    else
      base_remote=unresolved base_kind=unresolved
    fi
  fi

  base_branch=$named_base branch_source=$named_source
  if [ -z "$base_branch" ]; then
    branch_source=none
    if [ -n "$pr_base" ]; then
      base_branch=$pr_base branch_source=pull-request
    elif [ "$base_kind" = url ]; then
      base_branch=$(default_of "$base_remote")
      [ -n "$base_branch" ] && branch_source=remote-default
    elif [ "$base_kind" = name ]; then
      index=0
      for remote in "${remotes[@]}"; do
        [ "$remote" = "$base_remote" ] && base_branch=${defaults[$index]}
        index=$((index + 1))
      done
      [ -n "$base_branch" ] && branch_source=remote-default
    fi
  fi

  base_ref=unresolved
  if [ "$base_kind" = none ]; then
    fetched='no (no remote)'
    [ -n "$base_branch" ] && base_ref="$base_branch (local)"
  elif [ "$base_kind" = unresolved ]; then
    fetched='no (base remote unresolved)'
  elif [ -z "$base_branch" ]; then
    fetched='no (base branch unresolved)'
  elif [ "$base_kind" = url ]; then
    if git fetch --quiet "$base_remote" "refs/heads/$base_branch" >/dev/null 2>&1 &&
      sha=$(git rev-parse --verify --quiet FETCH_HEAD); then
      base_ref="$sha (fetched from $base_remote)" fetched=yes
    else
      fetched="no (fetch from $base_remote failed, a URL has no stale ref)"
    fi
  else
    base_ref="$base_remote/$base_branch"
    if git fetch --quiet "$base_remote" "+refs/heads/$base_branch:refs/remotes/$base_remote/$base_branch" >/dev/null 2>&1; then
      fetched=yes
    elif git show-ref --verify --quiet "refs/remotes/$base_remote/$base_branch"; then
      fetched="no (fetch from $base_remote failed, stale $base_ref used)"
    else
      fetched="no (fetch from $base_remote failed, $base_ref is absent locally)"
    fi
  fi

  protected=()
  for name in "${defaults[@]}"; do
    add_protected "$name"
  done
  add_protected "$base_branch"
  while IFS= read -r line; do
    add_protected "${line%$'\r'}"
  done <<<"$host_protected"
  protected_list=''
  for name in "${protected[@]}"; do
    protected_list=${protected_list:+$protected_list, }$name
  done
  if [ -n "$gh_host" ] && [ -z "$missed" ]; then
    host_state=read
  else
    host_state="not consulted ($host_note; skipped: $missed)"
  fi

  printf 'base-branch: %s   source: %s\n' "${base_branch:-unresolved}" "$branch_source"
  printf 'base-remote: %s   source: %s\n' "$base_remote" "$base_source"
  printf 'base-ref:    %s   fetched: %s\n' "$base_ref" "$fetched"
  printf 'push-remote: %s   source: %s\n' "$push_remote" "$push_source"
  printf 'protected:   %s   host: %s\n' "${protected_list:-none}" "$host_state"
  asked=''
  if [ "$base_kind" = unresolved ]; then
    printf 'question:    Which remote holds the base branch? The remotes are: %s.\n' "$remote_list"
    asked=1
  fi
  if [ -z "$base_branch" ]; then
    if [ "$base_kind" = none ]; then
      printf 'question:    Which local branch is the base?\n'
    else
      printf 'question:    Which branch is the base?\n'
    fi
    asked=1
  fi
  if [ -n "$push_ask" ]; then
    printf 'question:    Which remote does this branch push to? The remotes are: %s.\n' "$remote_list"
    asked=1
  fi
  [ -n "$asked" ] || printf 'question:    none\n'
)
```
