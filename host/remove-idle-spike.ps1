<#
.SYNOPSIS
    Removes an idle spike's worktree FOLDER (Jiandu Home, W-PR2; PR #270 Dexter 1-3, 5, Miguel B1), with the guards of the worktree
    skill's own remover (Worktree.ps1 Remove-FinishedWorktree / Invoke-SweepPlan), minus the merged marker and the branch delete:
    its branch stays, so its commits are not lost. It dot-sources the skill's Worktree.ps1 and uses its helpers as they are.

    Under the folder's removal lock (Use-RemoveLock, shared with every other remover of that folder), it refuses, removing nothing, when:
      - the folder is the one this remover runs in, or dev, or not a worktree of a project;
      - it does not hold -Branch now (another branch, or a detached HEAD with commits that would be lost), or -Branch is not spike/*;
      - it has uncommitted or untracked files (Get-WorktreeChanges), another worktree inside it (Get-NestedWorktrees), or a
        gitignored file or folder that is not a directory link and cannot be made again (notes, documentation, a .env: git worktree
        remove would delete them without a word). What CAN be made again is allowed (PR #270 Q11, Miguel N1; Get-RemakeableNames):
        a top-level node_modules or .venv folder, and exactly the items dev\.claude-custom\worktree-setup.json "copy" puts into a new
        worktree (read now; a list that cannot be read allows node_modules and .venv only). Matched by exact name, case-insensitive;
        a folder holding a copied item is allowed only when every ignored file in it is a copied item;
      - it is `git worktree lock`ed;
      - something is using it (Test-FolderFree, with the skill's grace): on a busy folder git deletes files first and fails after.
    Then every directory link in it is unlinked first (Remove-DirectoryLinks: git follows a junction and would empty its target, such
    as dev\node_modules), and `git worktree remove` runs, never --force.

    Success: exit 0, "removed: <path>" (or "already removed: <path>" when the folder is gone). Refused: exit 2, one stderr line, the
    reason only, about "it" (PR #270 G3, Miguel N4: Home says "<branch> was not removed: <reason>.", so the reason names neither the
    branch, nor the full path, nor "not removed"). Failure: exit 1, one stderr line. Either way nothing else is touched.
.EXAMPLE
    & host\remove-idle-spike.ps1 -Path C:\Users\ricar\VibeCode\p\spike-x -Branch spike/x -ScriptsDir C:\Users\ricar\.claude\skills\worktree\scripts
#>
param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][string]$Branch,
    [Parameter(Mandatory)][string]$ScriptsDir,
    [string]$CurrentPath = (Get-Location).Path,
    [int]$LockTimeoutSeconds = 120
)
$ErrorActionPreference = 'Stop'

function Write-Refusal([string]$Text) { [Console]::Error.WriteLine($Text); exit 2 }

# PR #270 Q11: the worktree-relative items (forward slashes, no trailing slash) that worktree-setup.json copies into a new worktree.
# Only plain relative strings; one that is rooted or climbs (..) is dropped. A file that cannot be read or parsed gives none.
function Get-CopiedItems([string]$DevPath) {
    try {
        $cfg = Get-Content -LiteralPath (Join-Path $DevPath '.claude-custom\worktree-setup.json') -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    } catch { return @() }
    if ($null -eq $cfg -or $null -eq $cfg.PSObject.Properties['copy']) { return @() }
    return @(@($cfg.copy) | Where-Object { $_ -is [string] -and $_.Trim() } | ForEach-Object { $_.Trim().Replace('\', '/').Trim('/') } | Where-Object {
        $parts = $_ -split '/'
        $_ -and -not [IO.Path]::IsPathRooted($_) -and -not ($parts | Where-Object { $_ -eq '..' -or $_ -eq '.' -or -not $_ })
    })
}

# PR #270 Q11: is this gitignored entry (as `git ls-files --directory` prints it, relative, a folder ending in /) one that can be made
# again? Case-insensitive, exact names only.
function Test-Remakeable([string]$Root, [string]$Entry, [string[]]$Copied) {
    $rel = $Entry.TrimEnd('/')
    $isDir = $Entry.EndsWith('/')
    if ($isDir -and $rel -notmatch '/' -and @('node_modules', '.venv') -contains $rel) { return $true }    # top level only
    if ($Copied -contains $rel) { return $true }
    if (-not $isDir) { return $false }
    $prefix = "$rel/"
    if (-not ($Copied | Where-Object { $_.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) })) { return $false }
    # A folder that holds a copied item: every ignored file in it must be a copied item (or inside a copied folder)
    $r = Invoke-GitRaw $Root @('ls-files', '--others', '--ignored', '--exclude-standard', '--', $rel)
    if ($r.exit -ne 0) { return $false }
    $files = @($r.out -split "`n" | ForEach-Object { $_.TrimEnd("`r").Trim('"') } | Where-Object { $_ })
    foreach ($f in $files) {
        $inside = $Copied -contains $f -or ($Copied | Where-Object { $f.StartsWith("$_/", [StringComparison]::OrdinalIgnoreCase) })
        if (-not $inside) { return $false }
    }
    return $true
}

# PR #270 Dexter Q11-1: a git repository (a `.git` folder or file: a clone, a worktree of another repo) anywhere inside a folder that
# may go holds work that cannot be made again (`pip install -e git+...` clones into .venv\src\<pkg>; `--directory` shows only .venv/).
# Walks the folder without following links (they are unlinked before the removal). Returns $null, or
# @{ Kind = 'git' | 'unreadable'; Path = <full path> } for the first one found (a folder that cannot be listed is not known to be free
# of one).
function Find-NestedGit([string]$Dir) {
    $top = Get-Item -LiteralPath $Dir -Force -ErrorAction SilentlyContinue
    if (-not $top -or -not $top.PSIsContainer -or ($top.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $null }
    $stack = New-Object System.Collections.Stack
    $stack.Push($top)
    while ($stack.Count) {
        $d = $stack.Pop()
        try { $kids = $d.GetFileSystemInfos() } catch { return @{ Kind = 'unreadable'; Path = $d.FullName } }
        foreach ($c in $kids) {
            if ([string]::Equals($c.Name, '.git', [StringComparison]::OrdinalIgnoreCase)) { return @{ Kind = 'git'; Path = $c.FullName } }
            if ($c.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            if ($c -is [IO.DirectoryInfo]) { $stack.Push($c) }
        }
    }
    return $null
}

try {
    . (Join-Path $ScriptsDir 'Worktree.ps1')
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if (-not (Test-Path -LiteralPath $full -PathType Container)) { [Console]::Out.WriteLine("already removed: $full"); exit 0 }
    if (-not $Branch.StartsWith('spike/')) { Write-Refusal "it is not a spike/* branch" }
    $container = Get-ProjectContainer $full
    if (-not $container) { Write-Refusal "it is not a worktree of a project (no dev\.git above it)" }
    $dev = Get-DevPath $container
    if (Test-SamePath $full $dev) { Write-Refusal "it is the project's dev folder" }
    $copied = @(Get-CopiedItems $dev)

    $refusal = {
        if (-not (Test-Path -LiteralPath $full -PathType Container)) { return 'gone' }
        if (Test-PathInside $CurrentPath $full) { return "it is the folder this remover runs in" }
        $now = (Invoke-Git $full branch --show-current) -join ''
        if ($now -cne $Branch) { return "it is on $(if ($now) { $now } else { 'a detached HEAD' }) now" }
        $changes = @(Get-WorktreeChanges $full)
        if ($changes.Count) { return "it has $($changes.Count) unsaved file$(if ($changes.Count -ne 1) { 's' })" }
        $inner = @(Get-NestedWorktrees $dev $full)
        if ($inner.Count) { return "it has another worktree inside it ($(($inner | ForEach-Object { Split-Path $_ -Leaf }) -join ', '))" }
        # Every gitignored entry, collapsed to its top folder; a directory link is not a file of the spike (it is unlinked below); what
        # can be made again does not block (Q11)
        $r = Invoke-GitRaw $full @('ls-files', '--others', '--ignored', '--exclude-standard', '--directory')
        if ($r.exit -ne 0) { throw "git ls-files failed in ${full}: $($r.err.Trim())" }
        $entries = @($r.out -split "`n" | ForEach-Object { $_.TrimEnd("`r").Trim('"') } | Where-Object { $_ } | Where-Object {
            $item = Get-Item -LiteralPath (Join-Path $full ($_.TrimEnd('/'))) -Force -ErrorAction SilentlyContinue
            -not ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint))
        })
        $ignored = @($entries | Where-Object { -not (Test-Remakeable $full $_ $copied) })
        if ($ignored.Count) { return "it holds gitignored files that removing it would delete ($(($ignored | Select-Object -First 3) -join ', ')$(if ($ignored.Count -gt 3) { ', ...' }))" }
        # Dexter Q11-1: an allowed folder with a git repository anywhere inside it blocks
        foreach ($e in @($entries | Where-Object { $_.EndsWith('/') })) {
            $g = Find-NestedGit (Join-Path $full ($e.TrimEnd('/')))
            if ($g) {
                $at = $g.Path.Substring($full.Length).TrimStart('\')
                if ($g.Kind -eq 'git') { return "it has a git repository inside $($e.TrimEnd('/')) ($at)" }
                return "it has a folder that cannot be read inside $($e.TrimEnd('/')) ($at)"
            }
        }
        if (Test-WorktreeLocked $dev $full) { return "it is locked (git worktree lock)" }
        return $null
    }

    $result = Use-RemoveLock -LockPath $full -TimeoutSeconds $LockTimeoutSeconds -Body {
        $why = & $refusal
        if ($why -eq 'gone') { return 'already-removed' }
        if ($why) { return "refused:$why" }
        if (-not (Test-FolderFree $full -GraceSeconds $script:BusyGraceSeconds)) {
            return "refused:it is in use (a session, a terminal or an open file)"
        }
        Remove-DirectoryLinks $full
        Invoke-Git $dev worktree remove $full | Out-Null    # never --force
        return 'removed'
    }
    $result = [string](@($result)[-1])    # the last word: a helper's stray output must not become the result
    if ($result -eq 'removed') { [Console]::Out.WriteLine("removed: $full"); exit 0 }
    if ($result -eq 'already-removed') { [Console]::Out.WriteLine("already removed: $full"); exit 0 }
    if ($result.StartsWith('refused:')) { Write-Refusal $result.Substring(8) }
    [Console]::Error.WriteLine("the spike removal gave no answer ($result)"); exit 1
} catch {
    if ($_.Exception.Data['reason'] -eq 'busy') { Write-Refusal "another removal of it is still running" }
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
