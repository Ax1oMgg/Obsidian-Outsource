param([Parameter(Mandatory)][string]$Vault)
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '../obsidian-plugin'
$obsidian = Get-Item -LiteralPath (Join-Path $Vault '.obsidian')
$target = Join-Path $obsidian.FullName 'plugins/obsidian-outsource'
if ((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw 'The plugin directory must be a regular directory.'
}
[IO.Directory]::CreateDirectory($target) | Out-Null
foreach ($name in @('main.js', 'manifest.json', 'styles.css')) {
  Copy-Item -LiteralPath (Join-Path $source $name) -Destination (Join-Path $target $name) -Force
}
$repo = (Get-Item -LiteralPath (Join-Path $PSScriptRoot "..")).FullName
[IO.File]::WriteAllText((Join-Path $target "data.json"), (@{ repo = $repo } | ConvertTo-Json -Compress))
Write-Output $target
