# Base and Remote Resolver — PowerShell Procedure

PowerShell 7 implementation of the resolver defined in [base-and-remote.md](base-and-remote.md#how-to-call-it).

## PowerShell procedure

```powershell
$namedBase = ''
$namedSource = 'user'
$namedBaseRemote = ''
$namedPushRemote = ''
& {
  # A failing git or gh read is an answer here, so the caller's error options must not end the block early.
  $ErrorActionPreference = 'Continue'
  $PSNativeCommandUseErrorActionPreference = $false
  $gitPromptBefore = $env:GIT_TERMINAL_PROMPT
  $gcmPromptBefore = $env:GCM_INTERACTIVE
  $ghPromptBefore = $env:GH_PROMPT_DISABLED
  $env:GIT_TERMINAL_PROMPT = '0'
  $env:GCM_INTERACTIVE = 'never'
  $env:GH_PROMPT_DISABLED = '1'
  try {
    # Returns the default branch of a remote name or URL, or an empty string when it cannot be read.
    function Get-RemoteDefault([string]$Target) {
      $line = @(git ls-remote --symref "$Target" HEAD 2>$null) | Select-Object -First 1
      $lead = 'ref: refs/heads/'
      if ($line -and $line.StartsWith($lead, [StringComparison]::Ordinal)) {
        return ($line.Substring($lead.Length) -split '\s')[0]
      }
      $recorded = "$(git symbolic-ref --quiet "refs/remotes/$Target/HEAD" 2>$null)"
      $lead = "refs/remotes/$Target/"
      if ($recorded.StartsWith($lead, [StringComparison]::Ordinal)) { return $recorded.Substring($lead.Length) }
      return ''
    }

    $remotes = @(git remote | Where-Object { $_ })
    $count = $remotes.Count
    $branch = "$(git branch --show-current 2>$null)"

    $urls = @(); $remoteHosts = @(); $repos = @(); $defaults = @()
    $fulls = @(); $parents = @(); $parentUrls = @()
    foreach ($remote in $remotes) {
      $url = "$(git remote get-url "$remote" 2>$null)"
      $hostName = ''; $repo = ''
      if ($url -cmatch '^(?:https?|ssh|git)://(?:[^/@]*@)?([^/:]+)(?::[0-9]+)?/(.+)$') {
        $hostName = $Matches[1]; $repo = $Matches[2]
      } elseif ($url -notlike '*://*' -and $url -cmatch '^(?:[^/@:]+@)?([^/@:][^/@:]+):(.+)$') {
        $hostName = $Matches[1]; $repo = $Matches[2]
      }
      $repo = $repo -replace '^/', '' -replace '/$', '' -replace '\.git$', ''
      $urls += $url; $remoteHosts += $hostName.ToLowerInvariant(); $repos += $repo
      $defaults += "$(Get-RemoteDefault "$remote")"
      $fulls += ''; $parents += ''; $parentUrls += ''
    }
    $remoteList = $remotes -join ', '

    # Returns the remote whose host repository is $Repository, or an empty string.
    function Get-RemoteOf([string]$Repository) {
      for ($i = 0; $i -lt $count; $i++) {
        if ($fulls[$i] -and $fulls[$i] -ieq $Repository) { return $remotes[$i] }
      }
      return ''
    }

    $pushRemote = ''; $pushSource = 'none'; $pushAsk = $false
    if (-not $namedPushRemote) {
      if ($branch) { $pushRemote = "$(git config --get "branch.${branch}.pushRemote")" }
      if (-not $pushRemote) { $pushRemote = "$(git config --get remote.pushDefault)" }
    }
    if ($namedPushRemote) {
      $pushRemote = $namedPushRemote; $pushSource = 'user'
    } elseif ($pushRemote) {
      $pushSource = 'push-config'
    } else {
      if ($branch) { $pushRemote = "$(git config --get "branch.${branch}.remote")" }
      if ($pushRemote -eq '.') { $pushRemote = '' }
      if ($pushRemote) {
        $pushSource = 'upstream'
      } elseif ($count -eq 1) {
        $pushRemote = $remotes[0]; $pushSource = 'only-remote'
      } elseif ($count -eq 0) {
        $pushRemote = 'none'
      } else {
        $pushRemote = 'unresolved'; $pushAsk = $true
      }
    }

    $ghHost = ''; $hostNote = ''; $missed = @()
    $namedHosts = @($remoteHosts | Where-Object { $_ } | Select-Object -Unique)
    if ($count -eq 0) {
      $hostNote = 'no remote'
    } elseif ($namedHosts.Count -eq 0) {
      $hostNote = 'no remote is on a GitHub host'
    } elseif (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
      $hostNote = 'gh is not installed'
    } else {
      foreach ($hostName in $namedHosts) {
        gh auth status --hostname "$hostName" *> $null
        if ($LASTEXITCODE -eq 0) { $ghHost = $hostName; break }
      }
      if (-not $ghHost) { $hostNote = 'gh is not signed in to the host of any remote' }
    }

    $prRepo = ''; $prBase = ''; $hostProtected = @()
    if ($ghHost) {
      for ($i = 0; $i -lt $count; $i++) {
        if ($remoteHosts[$i] -ne $ghHost -or -not $repos[$i]) { continue }
        $fulls[$i] = $repos[$i]
        $out = "$(gh api --hostname "$ghHost" "repos/$($repos[$i])" --jq '[.full_name, .parent.full_name, .parent.clone_url, .parent.ssh_url] | @tsv' 2>$null)"
        if ($LASTEXITCODE -eq 0) {
          $fields = @($out.Trim("`r", "`n") -split "`t") + @('', '', '', '')
          if ($fields[0]) { $fulls[$i] = $fields[0] }
          $parents[$i] = $fields[1]
          $parentUrls[$i] = if ($urls[$i] -cmatch '^https?://') { $fields[2] } else { $fields[3] }
        } elseif ($missed -notcontains 'fork parent') {
          $missed += 'fork parent'
        }
      }

      if ($branch) {
        $seen = @(); $prFailed = $false
        :search foreach ($base in @($parents) + @($fulls)) {
          if (-not $base) { continue }
          foreach ($full in $fulls) {
            if (-not $full) { continue }
            $headRef = "$(($full -split '/')[0]):${branch}"
            if ($seen -ccontains "$base $headRef") { continue }
            $seen += "$base $headRef"
            $out = "$(gh api --hostname "$ghHost" --method GET "repos/$base/pulls" -f state=open -f "head=$headRef" --jq '.[0] | select(. != null) | [.base.repo.full_name, .base.ref] | @tsv' 2>$null)"
            if ($LASTEXITCODE -ne 0) { $prFailed = $true; continue }
            if ($out) {
              $fields = @($out.Trim("`r", "`n") -split "`t") + @('', '')
              $prRepo = $fields[0]; $prBase = $fields[1]
              break search
            }
          }
        }
        if (-not $prRepo -and $prFailed) { $missed += 'pull request base' }
      }

      $seen = @(); $protectionFailed = $false
      foreach ($full in @($fulls) + @($parents)) {
        if (-not $full -or $seen -ccontains $full) { continue }
        $seen += $full
        $out = @(gh api --hostname "$ghHost" --paginate --method GET "repos/$full/branches" -f protected=true -f per_page=100 --jq '.[].name' 2>$null)
        if ($LASTEXITCODE -eq 0) { $hostProtected += $out } else { $protectionFailed = $true }
      }
      if ($protectionFailed) { $missed += 'branch protection' }
      if ($missed.Count -gt 0) { $hostNote = 'gh could not read every source' }
    } else {
      $missed = @('pull request base', 'fork parent', 'branch protection')
    }

    # $baseKind is name, url, none or unresolved.
    $baseRemote = $namedBaseRemote; $baseSource = 'none'; $baseKind = ''
    if ($baseRemote) { $baseSource = 'user'; $baseKind = 'name' }
    if (-not $baseRemote -and $prRepo) {
      $baseRemote = "$(Get-RemoteOf "$prRepo")"
      if ($baseRemote) { $baseSource = 'pull-request'; $baseKind = 'name' }
    }
    if (-not $baseRemote) {
      for ($i = 0; $i -lt $count; $i++) {
        if (-not $parents[$i]) { continue }
        $baseRemote = "$(Get-RemoteOf "$($parents[$i])")"; $baseSource = 'host-parent'; $baseKind = 'name'
        if (-not $baseRemote) { $baseRemote = $parentUrls[$i]; $baseKind = 'url' }
        break
      }
    }
    if (-not $baseRemote) {
      $baseSource = 'none'
      if ($count -eq 1) {
        $baseRemote = $remotes[0]; $baseSource = 'only-remote'; $baseKind = 'name'
      } elseif ($count -eq 0) {
        $baseRemote = 'none'; $baseKind = 'none'
      } else {
        $baseRemote = 'unresolved'; $baseKind = 'unresolved'
      }
    }

    $baseBranch = $namedBase; $branchSource = $namedSource
    if (-not $baseBranch) {
      $branchSource = 'none'
      if ($prBase) {
        $baseBranch = $prBase; $branchSource = 'pull-request'
      } elseif ($baseKind -eq 'url') {
        $baseBranch = "$(Get-RemoteDefault "$baseRemote")"
        if ($baseBranch) { $branchSource = 'remote-default' }
      } elseif ($baseKind -eq 'name') {
        for ($i = 0; $i -lt $count; $i++) {
          if ($remotes[$i] -ceq $baseRemote) { $baseBranch = $defaults[$i] }
        }
        if ($baseBranch) { $branchSource = 'remote-default' }
      }
    }

    $baseRef = 'unresolved'
    if ($baseKind -eq 'none') {
      $fetched = 'no (no remote)'
      if ($baseBranch) { $baseRef = "$baseBranch (local)" }
    } elseif ($baseKind -eq 'unresolved') {
      $fetched = 'no (base remote unresolved)'
    } elseif (-not $baseBranch) {
      $fetched = 'no (base branch unresolved)'
    } elseif ($baseKind -eq 'url') {
      git fetch --quiet "$baseRemote" "refs/heads/$baseBranch" *> $null
      $sha = ''
      if ($LASTEXITCODE -eq 0) {
        $sha = "$(git rev-parse --verify --quiet FETCH_HEAD)"
      }
      if ($sha) {
        $baseRef = "$sha (fetched from $baseRemote)"; $fetched = 'yes'
      } else {
        $fetched = "no (fetch from $baseRemote failed, a URL has no stale ref)"
      }
    } else {
      $baseRef = "$baseRemote/$baseBranch"
      git fetch --quiet "$baseRemote" "+refs/heads/${baseBranch}:refs/remotes/$baseRemote/$baseBranch" *> $null
      if ($LASTEXITCODE -eq 0) {
        $fetched = 'yes'
      } else {
        git show-ref --verify --quiet "refs/remotes/$baseRemote/$baseBranch"
        if ($LASTEXITCODE -eq 0) {
          $fetched = "no (fetch from $baseRemote failed, stale $baseRef used)"
        } else {
          $fetched = "no (fetch from $baseRemote failed, $baseRef is absent locally)"
        }
      }
    }

    $protected = @()
    foreach ($name in @($defaults) + @($baseBranch) + @($hostProtected)) {
      $name = "$name".Trim()
      if ($name -and $protected -cnotcontains $name) { $protected += $name }
    }
    $protectedList = if ($protected.Count -gt 0) { $protected -join ', ' } else { 'none' }
    $missedList = $missed -join ', '
    $hostState = "not consulted ($hostNote; skipped: $missedList)"
    if ($ghHost -and $missed.Count -eq 0) { $hostState = 'read' }

    $shownBranch = if ($baseBranch) { $baseBranch } else { 'unresolved' }
    $result = @(
      "base-branch: $shownBranch   source: $branchSource"
      "base-remote: $baseRemote   source: $baseSource"
      "base-ref:    $baseRef   fetched: $fetched"
      "push-remote: $pushRemote   source: $pushSource"
      "protected:   $protectedList   host: $hostState"
    )
    $questions = @()
    if ($baseKind -eq 'unresolved') {
      $questions += "question:    Which remote holds the base branch? The remotes are: $remoteList."
    }
    if (-not $baseBranch) {
      if ($baseKind -eq 'none') {
        $questions += 'question:    Which local branch is the base?'
      } else {
        $questions += 'question:    Which branch is the base?'
      }
    }
    if ($pushAsk) {
      $questions += "question:    Which remote does this branch push to? The remotes are: $remoteList."
    }
    if ($questions.Count -eq 0) { $questions += 'question:    none' }
    $result + $questions
  } finally {
    # Assigning $null removes a variable that was not set before.
    $env:GIT_TERMINAL_PROMPT = $gitPromptBefore
    $env:GCM_INTERACTIVE = $gcmPromptBefore
    $env:GH_PROMPT_DISABLED = $ghPromptBefore
  }
}
$global:LASTEXITCODE = 0
```
