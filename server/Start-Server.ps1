[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$data = Join-Path $env:LOCALAPPDATA 'WhiteTailRelay'
if (-not (Test-Path -LiteralPath (Join-Path $data 'server.json'))) { throw '请先双击 Setup.cmd 完成首次配置。' }
$tokenFile = Join-Path $data 'slack-user.dpapi'
$proxyFile = Join-Path $data 'http-proxy.txt'
if (Test-Path -LiteralPath $proxyFile) {
    $proxyValue = (Get-Content -LiteralPath $proxyFile -Raw).Trim()
    if ($proxyValue) { $env:HTTPS_PROXY = $proxyValue; $env:HTTP_PROXY = $proxyValue }
}
$before = $env:WHITETAIL_SLACK_TOKEN
try {
    if (-not $before -and (Test-Path -LiteralPath $tokenFile)) {
        $secret = (Get-Content -LiteralPath $tokenFile -Raw).Trim() | ConvertTo-SecureString
        try {
            $credential = New-Object System.Management.Automation.PSCredential('SlackUser', $secret)
            $env:WHITETAIL_SLACK_TOKEN = $credential.GetNetworkCredential().Password
        } finally { $secret.Dispose() }
    }
    $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $config = Get-Content (Join-Path $data 'server.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($config.listen -ne '127.0.0.1:18643') { throw 'Configure the quota relay listen address as 127.0.0.1:18643 before starting.' }
    $env:NODE_USE_ENV_PROXY = '1'
    $relay = Start-Process (Join-Path $PSScriptRoot 'WhiteTailServer.exe') -ArgumentList ('-dir "{0}"' -f $data) -WindowStyle Hidden -PassThru
    try { & $node (Join-Path $PSScriptRoot 'dm.cjs') } finally { if (!$relay.HasExited) { $relay.Kill() } }
    if ($LASTEXITCODE -ne 0) { throw "服务已退出（$LASTEXITCODE）。" }
} finally { $env:WHITETAIL_SLACK_TOKEN = $before }
