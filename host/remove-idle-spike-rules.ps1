<#
.SYNOPSIS
    The rules host\remove-idle-spike.ps1 uses to tell a gitignored entry that can be made again (PR #270 Q11) from one that holds work.
    Dot-sourced after the worktree skill's Worktree.ps1 (it uses Read-SetupManifest, Resolve-SetupCopyPath and Invoke-GitRaw). Reads
    only; removes nothing. Every name is compared ordinally, case-insensitive (Dexter Q11-6: no linguistic match, so a look-alike name
    such as "node_modules" + a soft hyphen is another name).
#>

function Test-SameName([string]$A, [string]$B) { return [string]::Equals($A, $B, [StringComparison]::OrdinalIgnoreCase) }

# PR #270 Dexter Q11 r2 M2: git's ignored list, NUL-separated (-z), so a name is never C-quoted ("caf\303\251" stays café) and a path
# git lists is the path on disk. Relative, forward slashes, a folder ending in / (with --directory). Throws when git fails.
function Get-IgnoredEntries([string]$Root, [string[]]$More) {
    $r = Invoke-GitRaw $Root (@('-c', 'core.quotePath=false', 'ls-files', '--others', '--ignored', '--exclude-standard', '-z') + @($More))
    if ($r.exit -ne 0) { throw "git ls-files failed in ${Root}: $($r.err.Trim())" }
    return @($r.out -split "`0" | Where-Object { $_ })
}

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
    try { $files = Get-IgnoredEntries $Root @('--', $rel) } catch { return $false }
    foreach ($f in $files) {
        if (@($Copied | Where-Object { Test-InItem $f $_ }).Count -eq 0) { return $false }
    }
    return $true
}

<#
    PR #270 Dexter Q11-1: a git repository (a `.git` folder or file: a clone, a worktree of another repo) anywhere inside a folder that
    may go holds work that cannot be made again (`pip install -e git+...` clones into .venv\src\<pkg>; `--directory` shows only .venv/).
    Walks the folder without following links (they are unlinked before the removal). Returns $null, or
    @{ Kind = 'git' | 'unreadable' | 'missing'; Path = <full path> } for the first one found (a folder that cannot be listed, or that
    git listed and is not found, is not known to be free of one).
#>
# M1 (Dexter Q11 r2): pip's other VCS backends (hg+, svn+, bzr+) clone into the same <venv>\src; any of these, folder or file, blocks
$script:RepositoryNames = @('.git', '.hg', '.svn', '.bzr', '_darcs')

function Find-NestedGit([string]$Dir) {
    $top = Get-Item -LiteralPath $Dir -Force -ErrorAction SilentlyContinue
    if (-not $top) { return @{ Kind = 'missing'; Path = $Dir } }       # M2: git listed it; not finding it is a doubt, never "clean"
    if (-not $top.PSIsContainer -or ($top.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $null }
    $stack = New-Object System.Collections.Stack
    $stack.Push($top)
    while ($stack.Count) {
        $d = $stack.Pop()
        try { $kids = $d.GetFileSystemInfos() } catch { return @{ Kind = 'unreadable'; Path = $d.FullName } }
        foreach ($c in $kids) {
            if (@($script:RepositoryNames | Where-Object { Test-SameName $c.Name $_ }).Count -gt 0) { return @{ Kind = 'git'; Path = $c.FullName } }
            if ($c.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            if ($c -is [IO.DirectoryInfo]) { $stack.Push($c) }
        }
    }
    return $null
}

<#
    PR #270 Dexter Q11-3 (Q13, a design default waiting for Ricardo): a copied item is "made again" only while it is byte-identical to
    dev's copy and dev still has it. Setup never overwrites a file the worktree has, so an edited copy (a new .env key) is work, and
    when dev lost its copy the spike's is the only one. A folder compares every file in it (links skipped: they are unlinked, never
    followed). Returns $null, or the refusal: "it has a changed <item>", "dev has no <item>".
#>
function Compare-FileWithDev([string]$Mine, [string]$Theirs, [string]$Rel) {
    $t = Get-Item -LiteralPath $Theirs -Force -ErrorAction SilentlyContinue
    if (-not $t -or $t.PSIsContainer) { return "dev has no $Rel" }
    $m = Get-Item -LiteralPath $Mine -Force -ErrorAction SilentlyContinue
    if (-not $m) { return "it has a $Rel that could not be found" }    # M2: a path git listed and Get-Item cannot find blocks
    if ($m.Length -ne $t.Length) { return "it has a changed $Rel" }
    try {
        $a = (Get-FileHash -LiteralPath $Mine -Algorithm SHA256 -ErrorAction Stop).Hash
        $b = (Get-FileHash -LiteralPath $Theirs -Algorithm SHA256 -ErrorAction Stop).Hash
    } catch { return "it has a $Rel that cannot be read" }
    if (-not [string]::Equals($a, $b, [StringComparison]::Ordinal)) { return "it has a changed $Rel" }
    return $null
}

function Compare-ItemWithDev([string]$Root, [string]$DevPath, [string]$Rel) {
    $win = $Rel.Replace('/', '\')
    $mine = Get-Item -LiteralPath (Join-Path $Root $win) -Force -ErrorAction SilentlyContinue
    if (-not $mine) { return "it has a $Rel that could not be found" }  # M2
    if ($mine.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $null }
    $theirs = Join-Path $DevPath $win
    if (-not $mine.PSIsContainer) { return Compare-FileWithDev $mine.FullName $theirs $Rel }
    if (-not (Test-Path -LiteralPath $theirs -PathType Container)) { return "dev has no $Rel" }
    $stack = New-Object System.Collections.Stack
    $stack.Push($mine)
    while ($stack.Count) {
        $d = $stack.Pop()
        try { $kids = $d.GetFileSystemInfos() } catch { return "it has a folder that cannot be read inside $Rel" }
        foreach ($c in $kids) {
            if ($c.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            if ($c -is [IO.DirectoryInfo]) { $stack.Push($c); continue }
            $sub = $c.FullName.Substring($mine.FullName.Length).TrimStart('\')
            $why = Compare-FileWithDev $c.FullName (Join-Path $theirs $sub) "$Rel/$($sub.Replace('\', '/'))"
            if ($why) { return $why }
        }
    }
    return $null
}

# The first difference from dev in an allowed gitignored entry ($null for node_modules / .venv, which are made again by their tools).
function Get-CopiedDifference([string]$Root, [string]$DevPath, [string]$Entry, [string[]]$Copied) {
    $rel = $Entry.TrimEnd('/')
    if ($Entry.EndsWith('/') -and -not $rel.Contains('/') -and ((Test-SameName $rel 'node_modules') -or (Test-SameName $rel '.venv'))) { return $null }
    if (@($Copied | Where-Object { Test-InItem $rel $_ }).Count -gt 0) { return Compare-ItemWithDev $Root $DevPath $rel }
    # a folder that holds copied items (Test-Remakeable allowed it only when every ignored file in it is one): each of those files
    try { $files = Get-IgnoredEntries $Root @('--', $rel) } catch { return "it has gitignored files in $rel that could not be listed" }
    foreach ($f in $files) {
        $why = Compare-ItemWithDev $Root $DevPath $f
        if ($why) { return $why }
    }
    return $null
}
