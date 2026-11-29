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
        remove would delete them without a word). What CAN be made again is allowed (PR #270 Q11, Miguel N1):
        a top-level node_modules or .venv folder, and exactly the items dev\.claude-custom\worktree-setup.json "copy" puts into a new
        worktree (read as setup reads it; a manifest setup would refuse allows node_modules and .venv only). The rules are in
        host\remove-idle-spike-rules.ps1; any allowed folder with a git repository inside it still blocks, and a copied item goes
        only while it is byte-identical to dev's copy and dev has it (Q13, a design default);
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

try {
    . (Join-Path $ScriptsDir 'Worktree.ps1')
    . (Join-Path $PSScriptRoot 'remove-idle-spike-rules.ps1')    # Get-CopiedItems, Test-Remakeable, Find-NestedGit (PR #270 Q11)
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
        # Dexter Q11-3 (Q13): a copied item goes only while it is the same as dev's copy, and dev has it
        foreach ($e in $entries) {
            $d = Get-CopiedDifference $full $dev $e $copied
            if ($d) { return $d }
        }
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
