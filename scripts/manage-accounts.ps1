$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
$action = $args[0]
. (Join-Path $PSScriptRoot "portal-settings.ps1")
$activePath = Join-Path $directory 'managed-accounts.dpapi'
$pendingPath = Join-Path $directory 'managed-accounts.pending.dpapi'
$sessionAdminPath = Join-Path $directory 'sessions-admin.dpapi'
$site = [uri]$settings.siteUrl
if (!$site.IsAbsoluteUri -or $site.Scheme -ne "https" -or $site.UserInfo -or $site.AbsolutePath -ne "/" -or $site.Query -or $site.Fragment) { throw "Set siteUrl to the HTTPS portal origin in portal.json." }
$origin = $site.GetLeftPart([UriPartial]::Authority)

function Reveal($encrypted) {
  return [Net.NetworkCredential]::new('', ($encrypted | ConvertTo-SecureString)).Password
}

function Read-Store($file) {
  return Read-Json (Reveal ([IO.File]::ReadAllText($file)))
}

function Copy-Map($object) {
  if ($object -isnot [pscustomobject]) { return $object }
  $map = [ordered]@{}
  foreach ($field in $object.PSObject.Properties) { $map[$field.Name] = Copy-Map $field.Value }
  return $map
}

function Read-Json([string]$value) {
  return Copy-Map ($value | ConvertFrom-Json)
}

function Move-Store($from, $to) {
  if ([IO.File]::Exists($to)) {
    $backup = $to + '.' + [guid]::NewGuid().ToString('N')
    [IO.File]::Replace($from, $to, $backup)
    [IO.File]::Delete($backup)
  } else {
    [IO.File]::Move($from, $to)
  }
}

function Save-Pending($state) {
  $encoded = $state | ConvertTo-Json -Compress -Depth 8
  $encrypted = ConvertTo-SecureString -String $encoded -AsPlainText -Force | ConvertFrom-SecureString
  $temp = $pendingPath + '.' + [guid]::NewGuid().ToString('N')
  try {
    [IO.File]::WriteAllText($temp, $encrypted)
    Move-Store $temp $pendingPath
  } finally {
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
  }
}

function Random-Base64($length) {
  $bytes = New-Object byte[] $length
  $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $generator.GetBytes($bytes) } finally { $generator.Dispose() }
  return [Convert]::ToBase64String($bytes)
}

function Account($password, [bool]$editor) {
  $salt = Random-Base64 16
  $deriver = [Security.Cryptography.Rfc2898DeriveBytes]::new(
    $password, [Convert]::FromBase64String($salt), 100000, [Security.Cryptography.HashAlgorithmName]::SHA256
  )
  try { $hash = $deriver.GetBytes(32) } finally { $deriver.Dispose() }
  $id = [guid]::NewGuid().ToString('N')
  return @{ id = $id; password = $password; editor = $editor; salt = $salt; hash = [Convert]::ToBase64String($hash); revision = $id }
}

function Read-Accounts {
  if (Test-Path -LiteralPath $activePath) { return Read-Store $activePath }
  $legacy = Read-Json ([IO.File]::ReadAllText((Join-Path $directory 'credentials.json')))
  $users = [ordered]@{}
  foreach ($name in $legacy.Keys) {
    $users[$name] = Account (Reveal $legacy[$name]) $true
    $users[$name].id = "legacy:$name"
  }
  return @{ key = (Random-Base64 32); users = $users }
}

function Preview-Accounts($state) {
  return @{
    accounts = @($state.users.Keys | Sort-Object | ForEach-Object { @{ name = $_; editor = $state.users[$_].editor } })
    pending = (Test-Path -LiteralPath $pendingPath)
  }
}

function Confirm-Cloud($state) {
  $first = @($state.users.Keys)[0]
  $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
  $signedIn = $false
  try {
    $response = Invoke-WebRequest -Uri "$origin/login" -Method Post -Headers @{ Origin = $origin } -Body @{
      name = $first; password = $state.users[$first].password; next = '/'
    } -WebSession $session -UseBasicParsing -TimeoutSec 15
    if ($response.StatusCode -ne 200) { return $false }
    $signedIn = $true
    $features = Invoke-RestMethod -Uri "$origin/api/features" -WebSession $session -UseBasicParsing -TimeoutSec 15
    return $state.revision -eq $features.accountRevision
  } catch { return $false }
  finally {
    if ($signedIn) {
      try { Invoke-WebRequest -Uri "$origin/logout" -Method Post -Headers @{ Origin = $origin } -WebSession $session -UseBasicParsing -TimeoutSec 15 | Out-Null }
      catch {}
    }
  }
}

function Set-WorkerSecret([string]$name, [string]$value) {
  $body = @{ secrets = @{ $name = @{ type = 'secret_text'; text = $value } } } | ConvertTo-Json -Compress -Depth 6
  $file = Join-Path $directory ('account-deploy-' + [guid]::NewGuid().ToString('N') + '.json')
  $previousAccountId = $env:CLOUDFLARE_ACCOUNT_ID
  try {
    [IO.File]::WriteAllText($file, $body)
    if ($configuredAccountId) { $env:CLOUDFLARE_ACCOUNT_ID = $configuredAccountId }
    & cf.cmd workers secrets bulk-edit --worker $settings.workerName --file $file *> $null
    if ($LASTEXITCODE) { throw 'Cloudflare не принял изменение. Проверьте вход в Cloudflare CLI и повторите операцию.' }
  } finally {
    $env:CLOUDFLARE_ACCOUNT_ID = $previousAccountId
    [IO.File]::Delete($file)
  }
}

function Deploy-Pending($state) {
  $users = [ordered]@{}
  foreach ($name in $state.users.Keys) {
    $record = $state.users[$name]
    $users[$name] = @{ id = $record.id; editor = $record.editor; salt = $record.salt; hash = $record.hash; revision = $record.revision }
  }
  $config = @{ key = $state.key; users = $users; retired = $state.retired; revision = $state.revision } | ConvertTo-Json -Compress -Depth 6
  Set-WorkerSecret 'VKR_MANAGED_ACCOUNTS' $config
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    Start-Sleep -Seconds (2 + $attempt)
    if (Confirm-Cloud $state) {
      Move-Store $pendingPath $activePath
      return
    }
  }
  throw 'Cloudflare ещё не подтвердил обновление. Изменения сохранены локально. Нажмите «Повторить применение».'
}

function Invoke-SessionAdmin($request) {
  if ($action -eq 'setup-sessions') {
    [IO.Directory]::CreateDirectory($directory) | Out-Null
    if (!(Test-Path -LiteralPath $sessionAdminPath)) {
      $key = Random-Base64 32
      $encrypted = ConvertTo-SecureString -String $key -AsPlainText -Force | ConvertFrom-SecureString
      $stream = [IO.File]::Open($sessionAdminPath, 'CreateNew', 'Write', 'None')
      try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($encrypted)
        $stream.Write($bytes, 0, $bytes.Length)
      } finally { $stream.Dispose() }
    }
    $key = Reveal ([IO.File]::ReadAllText($sessionAdminPath))
    $key | & gh.exe secret set VKR_SESSIONS_ADMIN --repo $settings.githubRepository *> $null
    if ($LASTEXITCODE) { throw 'GitHub не принял настройку сессий. Проверьте доступ GitHub CLI к секретам проекта.' }
    return @{ configured = $true }
  }
  if (!(Test-Path -LiteralPath $sessionAdminPath)) {
    throw 'Доступ к управлению сессиями ещё не настроен на этом компьютере.'
  }
  $key = Reveal ([IO.File]::ReadAllText($sessionAdminPath))
  $target = "$origin/api/admin/sessions"
  $method = 'Get'
  if ($action -eq 'revoke-session') {
    if ($request.id -cnotmatch '^[a-f0-9]{64}$') { throw 'Не удалось определить, какую сессию завершить.' }
    $target += "/$($request.id)"
    $method = 'Delete'
  }
  if ($action -in @('login-link', 'create-login-link', 'revoke-login-link')) {
    if ($request.name -cnotmatch '^[a-z][a-z0-9_-]{2,31}$') { throw 'Не удалось определить учётную запись.' }
    $target = "$origin/api/admin/login-links?name=$([Uri]::EscapeDataString($request.name))"
    if ($action -eq 'create-login-link') { $method = 'Post' }
    if ($action -eq 'revoke-login-link') { $method = 'Delete' }
  }
  try {
    $result = Invoke-WebRequest -Uri $target -Method $method -Headers @{ Authorization = "Bearer $key" } -MaximumRedirection 0 -UseBasicParsing -TimeoutSec 20
    if ($method -eq 'Delete' -and $result.StatusCode -eq 204) { return @{ revoked = $true } }
    if ($result.StatusCode -in @(200, 201) -and $result.Headers['Content-Type'] -match 'application/json') {
      return ($result.Content | ConvertFrom-Json)
    }
    throw 'Unexpected response'
  } catch {
    throw 'Портал не подтвердил операцию с сессиями. Проверьте выпуск сайта и настройку доступа, затем обновите вкладку.'
  }
}

try {
  $request = @{}
  if ($action -in @("password", "save", "remove", "revoke-session", "login-link", "create-login-link", "revoke-login-link")) {
    $payload = [Console]::In.ReadToEnd()
    if ($payload.Trim()) { $request = Read-Json $payload }
  }
  if ($action -in @('sessions', 'revoke-session', 'setup-sessions', 'login-link', 'create-login-link', 'revoke-login-link')) {
    Invoke-SessionAdmin $request | ConvertTo-Json -Compress -Depth 6
    exit
  }
  $state = Read-Accounts
  if ($action -eq 'list') {
    Preview-Accounts $state | ConvertTo-Json -Compress -Depth 5
    exit
  }
  if ($action -eq 'password') {
    if (!$state.users.Contains($request.name)) { throw 'Учётная запись не найдена.' }
    @{ password = $state.users[$request.name].password } | ConvertTo-Json -Compress
    exit
  }
  if ($action -notin @('save', 'remove', 'retry')) { throw 'Неизвестная команда управления доступом.' }
  $lockPath = Join-Path $directory 'account-manager.lock'
  $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
  try {
    if (Test-Path -LiteralPath $pendingPath) {
      if ($action -ne 'retry') { throw 'Сначала примените ожидающее обновление доступа.' }
      $state = Read-Store $pendingPath
      if (Confirm-Cloud $state) { Move-Store $pendingPath $activePath }
      else { Deploy-Pending $state }
    } else {
      if ($action -eq 'retry') { throw 'Нет ожидающего обновления.' }
      $state = Read-Accounts
      $users = $state.users
      $current = [string]$request.current
      if ($current -and !$users.Contains($current)) { throw 'Учётная запись не найдена.' }
      if ($action -eq 'remove') {
        if (!$current -or $users.Count -le 1) { throw 'Оставьте хотя бы одну учётную запись.' }
        $previous = $users[$current]
        $id = if ($previous.id) { $previous.id } else { $previous.revision }
        if (!$state.retired) { $state.retired = [ordered]@{} }
        $state.retired[$id] = @{ name = $current; editor = $previous.editor; legacyRevision = $previous.revision }
        $users.Remove($current)
      } else {
        $name = ([string]$request.name).Trim().ToLowerInvariant()
        if ($name -cnotmatch '^[a-z][a-z0-9_-]{2,31}$') { throw 'Логин должен содержать 3–32 символа, начинаясь с латинской буквы.' }
        if ($name -ne $current -and $users.Contains($name)) { throw 'Этот логин уже занят.' }
        if (!$current -and $users.Count -ge 20) { throw 'Достигнут предел в 20 учётных записей.' }
        $password = [string]$request.password
        if (!$password -and $current) { $password = $users[$current].password }
        if (!$password) { $password = (Random-Base64 24).Replace('+', '-').Replace('/', '_') }
        if ($password.Length -lt 12 -or $password.Length -gt 128 -or [string]::IsNullOrWhiteSpace($password)) {
          throw 'Пароль должен содержать от 12 до 128 символов.'
        }
        $record = Account $password ($request.editor -eq $true)
        if ($current) {
          $previous = $users[$current]
          $record.id = if ($previous.id) { $previous.id } else { $previous.revision }
          $record.revision = $previous.revision
          $users.Remove($current)
        }
        $users[$name] = $record
      }
      $state.revision = [guid]::NewGuid().ToString('N')
      Save-Pending $state
      Deploy-Pending $state
    }
    Preview-Accounts $state | ConvertTo-Json -Compress -Depth 5
  } finally {
    $lock.Dispose()
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
