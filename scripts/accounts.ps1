param(
  [ValidateSet('Show', 'Deploy', 'Verify', 'ConnectGitHub', 'ConnectCi')]
  [string]$Action = 'Show',
  [string]$SiteUrl,
  [switch]$FromClipboard
)

$ErrorActionPreference = 'Stop'
$token = $null
. (Join-Path $PSScriptRoot "portal-settings.ps1")
$credentials = Join-Path $directory 'credentials.json'
$signingKey = Join-Path $directory 'signing-key.dpapi'

function New-RandomBytes([int]$Length) {
  $bytes = New-Object byte[] $Length
  $random = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $random.GetBytes($bytes) } finally { $random.Dispose() }
  return ,$bytes
}

function Read-LocalCredentials {
  if (!(Test-Path -LiteralPath $credentials)) { throw 'На этом компьютере пока нет паролей стенда.' }
  return Get-Content -Raw -LiteralPath $credentials | ConvertFrom-Json
}

function Read-Password($Encrypted) {
  return (New-Object pscredential 'vkr', ($Encrypted | ConvertTo-SecureString)).GetNetworkCredential().Password
}

function Read-ServiceToken([string]$Prompt, [switch]$UseClipboard) {
  if ($UseClipboard) {
    [void](Read-Host 'Нажмите Copy у токена в браузере, затем вернитесь сюда и нажмите Enter' -AsSecureString)
    return ([string](Get-Clipboard -Raw)).Trim()
  }
  $secure = Read-Host "$Prompt (символы скрыты)" -AsSecureString
  $value = (New-Object pscredential 'vkr', $secure).GetNetworkCredential().Password.Trim()
  if ($value -eq [string][char]0x16) { throw 'PowerShell получил Ctrl+V как символ. Повторите команду с параметром -FromClipboard.' }
  return $value
}

if ($Action -eq 'Show') {
  $saved = Read-LocalCredentials
  foreach ($name in @('avtor', 'reviewer')) {
    [pscustomobject]@{ 'Логин' = $name; 'Пароль' = (Read-Password ($saved.$name)) }
  }
  return
}

if ($Action -eq 'ConnectCi') {
  $repo = $settings.githubRepository
  $visibility = gh repo view $repo --json visibility --jq .visibility
  if ($LASTEXITCODE -or $visibility -ne "PRIVATE") { throw "Для автоматического развёртывания нужен приватный репозиторий." }
  $accountId = if ($configuredAccountId) { $configuredAccountId } else { $env:CLOUDFLARE_ACCOUNT_ID }
  if (!$accountId) {
    $accounts = (cf.cmd auth whoami | ConvertFrom-Json).accounts
    if ($LASTEXITCODE -or $accounts.Count -ne 1) { throw "Укажите cloudflareAccountId в portal.json или проверьте вход в Cloudflare CLI." }
    $accountId = $accounts.id
  }
  $token = Read-ServiceToken "API-токен Cloudflare для Worker $($settings.workerName)" -UseClipboard:$FromClipboard
  if ($token -cnotmatch '^[A-Za-z0-9_-]+$' -or $token.StartsWith('github_pat_')) {
    throw 'Нужно значение API-токена Cloudflare. Скопируйте его с экрана после Create token.'
  }
  $token | gh secret set CLOUDFLARE_API_TOKEN --repo $repo
  if ($LASTEXITCODE) { throw 'Не удалось сохранить секрет в GitHub Actions.' }
  gh variable set CLOUDFLARE_ACCOUNT_ID --repo $repo --body $accountId
  if ($LASTEXITCODE) { throw 'Не удалось сохранить идентификатор аккаунта Cloudflare.' }
  gh variable set VKR_DEPLOY_ENABLED --repo $repo --body '1'
  if ($LASTEXITCODE) { throw 'Не удалось включить автоматическое развёртывание.' }
  gh workflow run site.yml --repo $repo
  if ($LASTEXITCODE) { throw 'Не удалось запустить проверочный workflow.' }
  return
}

if ($Action -eq 'Verify') {
  if (!$SiteUrl -or ([uri]$SiteUrl).Scheme -ne 'https') { throw 'Укажите HTTPS-адрес стенда.' }
  $origin = ([uri]$SiteUrl).GetLeftPart([UriPartial]::Authority)
  $saved = Read-LocalCredentials
  foreach ($name in @('avtor', 'reviewer')) {
    $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    $reply = Invoke-WebRequest -Uri "$origin/login" -Method Post -Headers @{ Origin = $origin } -Body @{
      name = $name; password = (Read-Password ($saved.$name)); next = '/'
    } -WebSession $session -UseBasicParsing
    if ($reply.StatusCode -ne 200 -or $reply.Content -notmatch '<main' -or $session.Cookies.Count -eq 0) {
      throw "Не удалось подтвердить вход под логином $name."
    }
    foreach ($path in @('/_review/tree.json', '/static/contentIndex.json')) {
      $asset = Invoke-WebRequest -Uri "$origin$path" -WebSession $session -UseBasicParsing
      if ($asset.StatusCode -ne 200 -or $asset.Content -match 'Вход на сайт проекта') { throw "Не открылся маршрут $path." }
    }
    Write-Output "Проверен вход $name, главная страница и индексы."
  }
  return
}

New-Item -ItemType Directory -Path $directory -Force | Out-Null
if ($Action -eq 'ConnectGitHub') {
  $visibility = gh repo view $settings.githubRepository --json visibility --jq .visibility
  if ($LASTEXITCODE -or $visibility -ne "PRIVATE") { throw "Для рецензирования нужен приватный репозиторий." }
  $token = Read-ServiceToken 'Вставьте значение токена GitHub для этого проекта' -UseClipboard:$FromClipboard
  if (!$token) { throw 'Токен не введён. Скопируйте значение токена на экране GitHub после Generate token.' }
  if ($token.Contains('*')) { throw 'В запрос вставлены символы маски. Скопируйте исходное значение кнопкой Copy на экране GitHub после Generate token.' }
  if ($token -cnotmatch '^github_pat_[A-Za-z0-9_]+$') { throw 'Вставьте полный fine-grained токен GitHub. Его значение начинается с github_pat_.' }
}
if (!(Test-Path -LiteralPath $credentials)) {
  $saved = @{}
  foreach ($name in @('avtor', 'reviewer')) {
    $password = [Convert]::ToBase64String((New-RandomBytes 24)).Replace('+', '-').Replace('/', '_')
    $saved[$name] = ConvertTo-SecureString -String $password -AsPlainText -Force | ConvertFrom-SecureString
  }
  $saved | ConvertTo-Json -Compress | Set-Content -LiteralPath $credentials -Encoding UTF8
}

$saved = Read-LocalCredentials
$users = @{}
foreach ($name in @('avtor', 'reviewer')) {
  $salt = New-RandomBytes 16
  $algorithm = New-Object Security.Cryptography.Rfc2898DeriveBytes (
    (Read-Password ($saved.$name)), $salt, 100000, [Security.Cryptography.HashAlgorithmName]::SHA256
  )
  try { $hash = $algorithm.GetBytes(32) } finally { $algorithm.Dispose() }
  $users[$name] = @{
    salt = [Convert]::ToBase64String($salt)
    hash = [Convert]::ToBase64String($hash)
    editor = $true
  }
}
[string]$key = if (Test-Path -LiteralPath $signingKey) {
  Read-Password (Get-Content -Raw -LiteralPath $signingKey)
} else {
  $newKey = [Convert]::ToBase64String((New-RandomBytes 32))
  $encrypted = ConvertTo-SecureString -String $newKey -AsPlainText -Force | ConvertFrom-SecureString
  [IO.File]::WriteAllText($signingKey, $encrypted)
  $newKey
}
$configuration = @{ key = $key; users = $users } | ConvertTo-Json -Compress -Depth 4
$temp = Join-Path $directory ('deploy-' + [Guid]::NewGuid().ToString('N') + '.json')
Push-Location (Join-Path $PSScriptRoot '..')
try {
  $workerSecrets = @{ VKR_ACCOUNTS = $configuration }
  if ($token) { $workerSecrets.GITHUB_PROJECT_TOKEN = $token }
  [IO.File]::WriteAllText($temp, ($workerSecrets | ConvertTo-Json -Compress))
  $previous = $env:VKR_ENABLE_WORKERS_DEV
  $previousAccountId = $env:CLOUDFLARE_ACCOUNT_ID
  try {
    $env:VKR_ENABLE_WORKERS_DEV = '1'
    if ($configuredAccountId) { $env:CLOUDFLARE_ACCOUNT_ID = $configuredAccountId }
    & cf.cmd deploy --secrets-file $temp
    if ($LASTEXITCODE) { throw "Cloudflare CLI завершился с кодом $LASTEXITCODE." }
  } finally {
    $env:VKR_ENABLE_WORKERS_DEV = $previous
    $env:CLOUDFLARE_ACCOUNT_ID = $previousAccountId
  }
} finally {
  if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
  Pop-Location
}
if ($Action -eq 'ConnectGitHub') { Write-Output 'Токен GitHub передан в секрет Worker.' }
else { Write-Output 'Готовы два отдельных логина. Пароли зашифрованы средствами Windows для текущего пользователя.' }
