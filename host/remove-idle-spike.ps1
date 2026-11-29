<#
.SYNOPSIS
    Removes an idle spike's worktree FOLDER (Jiandu Home, W-PR2; PR #270 Dexter 1-3, 5, Miguel B1), with the guards of the worktree
    skill's own remover (Worktree.ps1 Remove-FinishedWorktree / Invoke-SweepPlan), minus the merged marker and the branch delete:
    its branch stays, so its commits are not lost. It dot-sources the skill's Worktree.ps1 and uses its helpers as they are.

    Under the folder's removal lock (Use-RemoveLock, shared with every other remover of that folder), it refuses, removing nothing, when:
      - the folder is the one this remover runs in, or dev, or not a worktree of a project;
      - it does not hold -Branch now (another branch, or a detached HEAD with commits that would be lost), or -Branch is not spike/*;
      - it has uncommitted or untracked files (Get-WorktreeChanges), another worktree inside it (Get-NestedWorktrees), or ANY
        gitignored file or folder that is not a directory link (notes, documentation, a .env: git worktree remove would delete them
        without a word);
      - it is `git worktree lock`ed;
      - something is using it (Test-FolderFree, with the skill's grace): on a busy folder git deletes files first and fails after.
    Then every directory link in it is unlinked first (Remove-DirectoryLinks: git follows a junction and would empty its target, such
    as dev\node_modules), and `git worktree remove` runs, never --force.

    Success: exit 0, "removed: <path>" (or "already removed: <path>" when the folder is gone). Refused: exit 2, one stderr line, the
    reason. Failure: exit 1, one stderr line. Either way nothing else is touched.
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
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if (-not (Test-Path -LiteralPath $full -PathType Container)) { [Console]::Out.WriteLine("already removed: $full"); exit 0 }
    if (-not $Branch.StartsWith('spike/')) { Write-Refusal "$Branch is not a spike/* branch. Nothing was removed." }
    $container = Get-ProjectContainer $full
    if (-not $container) { Write-Refusal "$full is not a worktree of a project (no dev\.git above it). Nothing was removed." }
    $dev = Get-DevPath $container
    if (Test-SamePath $full $dev) { Write-Refusal "dev is never removed." }

    $refusal = {
        if (-not (Test-Path -LiteralPath $full -PathType Container)) { return 'gone' }
        if (Test-PathInside $CurrentPath $full) { return "$full is the folder this remover runs in. Nothing was removed." }
        $now = (Invoke-Git $full branch --show-current) -join ''
        if ($now -cne $Branch) {
            return "$full is on $(if ($now) { $now } else { 'a detached HEAD' }) now, not $Branch. Nothing was removed."
        }
        $changes = @(Get-WorktreeChanges $full)
        if ($changes.Count) { return "$full has $($changes.Count) unsaved file$(if ($changes.Count -ne 1) { 's' }). Nothing was removed." }
        $inner = @(Get-NestedWorktrees $dev $full)
        if ($inner.Count) { return "$full has another worktree inside it ($($inner -join ', ')). Nothing was removed." }
        # Every gitignored entry, collapsed to its top folder; a directory link is not a file of the spike (it is unlinked below)
        $r = Invoke-GitRaw $full @('ls-files', '--others', '--ignored', '--exclude-standard', '--directory')
        if ($r.exit -ne 0) { throw "git ls-files failed in ${full}: $($r.err.Trim())" }
        $ignored = @($r.out -split "`n" | ForEach-Object { $_.TrimEnd("`r").Trim('"') } | Where-Object { $_ } | Where-Object {
            $item = Get-Item -LiteralPath (Join-Path $full ($_.TrimEnd('/'))) -Force -ErrorAction SilentlyContinue
            -not ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint))
        })
        if ($ignored.Count) { return "$full holds gitignored files that removing it would delete ($(($ignored | Select-Object -First 3) -join ', ')$(if ($ignored.Count -gt 3) { ', ...' })). Nothing was removed." }
        if (Test-WorktreeLocked $dev $full) { return "$full is locked (git worktree lock). Nothing was removed." }
        return $null
    }

    $result = Use-RemoveLock -LockPath $full -TimeoutSeconds $LockTimeoutSeconds -Body {
        $why = & $refusal
        if ($why -eq 'gone') { return 'already-removed' }
        if ($why) { return "refused:$why" }
        if (-not (Test-FolderFree $full -GraceSeconds $script:BusyGraceSeconds)) {
            return "refused:$full is in use (a session, a terminal or an open file). Nothing was removed."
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
    if ($_.Exception.Data['reason'] -eq 'busy') { Write-Refusal $_.Exception.Message }
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
