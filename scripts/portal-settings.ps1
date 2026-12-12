$root = Join-Path $PSScriptRoot ".."
$settings = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root "portal.json") | ConvertFrom-Json
if ($settings.githubRepository -notmatch "^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+$" -or ($settings.githubRepository -match "/\.{1,2}$")) { throw "Set githubRepository in portal.json." }
if ($settings.workerName -cnotmatch "^[a-z0-9][a-z0-9-]{0,62}$") { throw "Set workerName in portal.json." }
$configuredAccountId = $settings.cloudflareAccountId
if ($configuredAccountId -and $configuredAccountId -notmatch "^[a-f0-9]{32}$") {
  throw "Set a valid cloudflareAccountId in portal.json."
}
$directory = Join-Path $env:LOCALAPPDATA ("Obsidian-Outsource\" + $settings.githubRepository.Replace("/", "\") + "\" + $settings.workerName)
