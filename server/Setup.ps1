[CmdletBinding()]
param([string]$ServerUrl, [switch]$SkipChatSetup)
$ErrorActionPreference = 'Stop'
$server = Join-Path $PSScriptRoot 'WhiteTailServer.exe'
$data = Join-Path $env:LOCALAPPDATA 'WhiteTailRelay'
if (-not (Test-Path -LiteralPath $server)) { throw '请完整解压服务器包后再启动。' }
if (-not (Test-Path -LiteralPath (Join-Path $data 'server.json'))) {
    if (-not $ServerUrl) { $ServerUrl = (Read-Host '输入笔记本能访问的服务器 HTTPS 地址（例如 https://你的服务器地址:8643）').Trim() }
    $team = Read-Host 'Slack workspace ID'
    $owner = Read-Host 'Your Slack user ID'
    $dot = Read-Host 'Dot Slack user ID'
    $channel = Read-Host 'Dot direct message channel ID'
    if ($team -notmatch '^T[A-Z0-9]+$' -or $owner -notmatch '^U[A-Z0-9]+$' -or $dot -notmatch '^U[A-Z0-9]+$' -or $channel -notmatch '^D[A-Z0-9]+$') { throw 'Invalid Slack IDs.' }
    $codex = (Get-Command codex.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    & $server -init -dir $data -public-url $ServerUrl -team $team -owner $owner -dot $dot -channel $channel
    if ($LASTEXITCODE -ne 0) { throw '初始化未完成，请核对地址和控制台错误。' }
    $configFile = Join-Path $data 'server.json'
    $config = Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $config.listen = '127.0.0.1:18643'
    $config.codexPath = $codex
    [IO.File]::WriteAllText($configFile, ($config | ConvertTo-Json -Depth 10))
} else { Write-Host '沿用该 Windows 用户已有的配对与服务器配置。' }
if (-not $SkipChatSetup) {
    Write-Host 'Slack 用户令牌只需在服务器填写。可直接回车，先单独使用额度功能。'
    $token = Read-Host 'Slack User OAuth Token（输入时隐藏）' -AsSecureString
    if ($token.Length) {
        $tokenFile = Join-Path $data 'slack-user.dpapi'
        $token | ConvertFrom-SecureString | Set-Content -LiteralPath $tokenFile -Encoding ASCII
        Write-Host '已用本 Windows 账户加密保存。'
    }
    $token.Dispose()
}
$proxyFile = Join-Path $data 'http-proxy.txt'
$proxyInput = (Read-Host '服务器已有的本地 HTTP 代理地址（可选，回车沿用现有环境）').Trim()
if ($proxyInput) {
    $u = $null
    if (-not [Uri]::TryCreate($proxyInput, [UriKind]::Absolute, [ref]$u) -or $u.Scheme -notin 'http','https' -or $u.UserInfo -or $u.Query -or $u.Fragment -or $u.AbsolutePath -ne '/') { throw '请输入仅含协议、主机及端口的代理地址。' }
    Set-Content -LiteralPath $proxyFile -Value $u.AbsoluteUri -Encoding ASCII
}
Write-Host ''
Write-Host "把此配对文件私下复制到笔记本，再从桌宠菜单导入：$(Join-Path $data 'client-pairing.json')"
Write-Host '下面将启动服务器。窗口运行期间保持打开。下次双击 Start-Server.cmd 即可。'
& (Join-Path $PSScriptRoot 'Start-Server.ps1')
