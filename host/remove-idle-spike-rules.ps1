<#
.SYNOPSIS
    The rules host\remove-idle-spike.ps1 uses to tell a gitignored entry that can be made again (PR #270 Q11) from one that holds work.
    Dot-sourced after the worktree skill's Worktree.ps1 (it uses Read-SetupManifest, Resolve-SetupCopyPath and Invoke-GitRaw). Reads
    only; removes nothing. Every name is compared ordinally, case-insensitive (Dexter Q11-6: no linguistic match, so a look-alike name
    such as "node_modules" + a soft hyphen is another name).
#>

function Test-SameName([string]$A, [string]$B) { return [string]::Equals($A, $B, [StringComparison]::OrdinalIgnoreCase) }

# Is $Rel the item $Item, or inside it? Both worktree-relative, forward slashes, no trailing slash.
function Test-InItem([string]$Rel, [string]$Item) {
    return (Test-SameName $Rel $Item) -or $Rel.StartsWith("$Item/", [StringComparison]::OrdinalIgnoreCase)
}

<#
    The worktree-relative items (forward slashes, no trailing slash) that dev\.claude-custom\worktree-setup.json "copy" puts into a new
    worktree, read the way the skill's setup reads it (Dexter Q11-2): Read-SetupManifest (a JSON object with only "copy" and "run",
    each a list of non-blank strings), and Resolve-SetupCopyPath for every item, BEFORE anything is stripped (a rooted "/documentation"
    is refused, never turned into "documentation"). When setup would refuse the manifest (or there is none, or this skill has no such
    helpers) there are no copied items: only node_modules and .venv are allowed. An item with an empty, "." or ".." segment ("a//b",
    "a/./b", "a/../b") is dropped (Dexter Q11-5).
#>
function Get-CopiedItems([string]$DevPath) {
    $file = Join-Path $DevPath '.claude-custom\worktree-setup.json'
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return @() }
    if (-not (Get-Command Read-SetupManifest -ErrorAction SilentlyContinue) -or -not (Get-Command Resolve-SetupCopyPath -ErrorAction SilentlyContinue)) { return @() }
    try { $m = Read-SetupManifest $file } catch { return @() }
    $out = New-Object System.Collections.Generic.List[string]
    foreach ($e in @($m.copy)) {
        try { [void](Resolve-SetupCopyPath $e $DevPath) } catch { return @() }    # setup refuses the whole manifest on one bad item
        $rel = $e.Trim().Replace('\', '/').TrimEnd('/')                              # only now, and only a folder's trailing slash
        $bad = @($rel -split '/' | Where-Object { $_ -eq '' -or $_ -eq '.' -or $_ -eq '..' })
        if ($bad.Count -gt 0) { continue }
        $out.Add($rel)
    }
    return $out.ToArray()
}

<#
    Is this gitignored entry (as `git ls-files --others --ignored --directory` prints it: relative, a folder ending in /) one that can be
    made again? A top-level node_modules or .venv folder; an entry that is a copied item or inside one (Dexter Q11-4: git lists a file
    on its own when its folder is not wholly ignored); a folder that holds copied items only when every ignored file in it is one.
#>
function Test-Remakeable([string]$Root, [string]$Entry, [string[]]$Copied) {
    $rel = $Entry.TrimEnd('/')
    $isDir = $Entry.EndsWith('/')
    if ($isDir -and -not $rel.Contains('/') -and ((Test-SameName $rel 'node_modules') -or (Test-SameName $rel '.venv'))) { return $true }
    if (@($Copied | Where-Object { Test-InItem $rel $_ }).Count -gt 0) { return $true }
    if (-not $isDir) { return $false }
    if (@($Copied | Where-Object { Test-InItem $_ $rel }).Count -eq 0) { return $false }
    $r = Invoke-GitRaw $Root @('ls-files', '--others', '--ignored', '--exclude-standard', '--', $rel)
    if ($r.exit -ne 0) { return $false }
    foreach ($f in @($r.out -split "`n" | ForEach-Object { $_.TrimEnd("`r").Trim('"') } | Where-Object { $_ })) {
        if (@($Copied | Where-Object { Test-InItem $f $_ }).Count -eq 0) { return $false }
    }
    return $true
}

<#
    PR #270 Dexter Q11-1: a git repository (a `.git` folder or file: a clone, a worktree of another repo) anywhere inside a folder that
    may go holds work that cannot be made again (`pip install -e git+...` clones into .venv\src\<pkg>; `--directory` shows only .venv/).
    Walks the folder without following links (they are unlinked before the removal). Returns $null, or
    @{ Kind = 'git' | 'unreadable'; Path = <full path> } for the first one found (a folder that cannot be listed is not known to be
    free of one).
#>
function Find-NestedGit([string]$Dir) {
    $top = Get-Item -LiteralPath $Dir -Force -ErrorAction SilentlyContinue
    if (-not $top -or -not $top.PSIsContainer -or ($top.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $null }
    $stack = New-Object System.Collections.Stack
    $stack.Push($top)
    while ($stack.Count) {
        $d = $stack.Pop()
        try { $kids = $d.GetFileSystemInfos() } catch { return @{ Kind = 'unreadable'; Path = $d.FullName } }
        foreach ($c in $kids) {
            if (Test-SameName $c.Name '.git') { return @{ Kind = 'git'; Path = $c.FullName } }
            if ($c.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            if ($c -is [IO.DirectoryInfo]) { $stack.Push($c) }
        }
    }
    return $null
}
