<#
.SYNOPSIS
    Builds the site and sends it to an existing IIS site with Web Deploy (WMSVC, port 8172).

.DESCRIPTION
    Server, user, site and address come from src/deploy.local.json, which is not in git (see deploy.example.json).
    The password is asked for once and kept in src/deploy.local.pubxml.user, encrypted by Windows for this user (DPAPI).
    The file has the format of Visual Studio, so a <profile>.pubxml.user with a saved password can be copied there.
    Files that are only on the server stay there; -DeleteExtra removes them.
    Run it with Windows PowerShell 5.1. The site itself is created on the server by setup-iis.ps1.

.EXAMPLE
    .\deploy.ps1 -WhatIf
    .\deploy.ps1
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [switch]$DeleteExtra,
    [switch]$SkipBuild,
    [switch]$ForgetPassword
)

$ErrorActionPreference = 'Stop'
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$sourceDir = Split-Path -Parent $scriptDir
$configFile = Join-Path $sourceDir 'deploy.local.json'
$passwordFile = Join-Path $sourceDir 'deploy.local.pubxml.user'
$siteDir = Join-Path $sourceDir 'dist'

Add-Type -AssemblyName System.Security

function Read-SavedPassword([string]$file) {
    $xml = [xml][System.IO.File]::ReadAllText($file)
    $encrypted = $xml.Project.PropertyGroup.EncryptedPassword | Where-Object { $_ } | Select-Object -First 1
    if (-not $encrypted) { throw "$file has no EncryptedPassword. Run again with -ForgetPassword." }
    try {
        $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($encrypted), $null, 'CurrentUser')
    }
    catch { throw "$file was saved by another Windows user or on another machine. Run again with -ForgetPassword." }
    return [System.Text.Encoding]::Unicode.GetString($bytes)
}

function Save-Password([string]$file, [string]$password) {
    $bytes = [System.Security.Cryptography.ProtectedData]::Protect([System.Text.Encoding]::Unicode.GetBytes($password), $null, 'CurrentUser')
    [System.IO.File]::WriteAllText($file, @"
<?xml version="1.0" encoding="utf-8"?>
<Project>
  <PropertyGroup>
    <EncryptedPassword>$([Convert]::ToBase64String($bytes))</EncryptedPassword>
  </PropertyGroup>
</Project>
"@)
}

if ($PSVersionTable.PSEdition -eq 'Core') { throw 'Run this with Windows PowerShell 5.1 (powershell.exe): Web Deploy needs .NET Framework.' }
if (-not (Test-Path $configFile)) { throw "Copy deploy.example.json to $configFile and fill it in." }
$config = [System.IO.File]::ReadAllText($configFile) | ConvertFrom-Json
foreach ($key in 'server', 'user', 'site', 'url') {
    if (-not $config.$key) { throw "deploy.local.json: '$key' is missing." }
}
if ($config.site -notmatch '^[\w.-]+$') { throw "deploy.local.json: 'site' must be the plain name of an IIS site." }

if (-not $SkipBuild) {
    & node (Join-Path $scriptDir 'build-site.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Building the site failed.' }
}
if (-not (Test-Path (Join-Path $siteDir 'web.config'))) { throw "$siteDir has no site. Run without -SkipBuild." }

$library = "$env:ProgramFiles\IIS\Microsoft Web Deploy V3\Microsoft.Web.Deployment.dll"
if (-not (Test-Path $library)) { throw 'Web Deploy 3.6 or later is not installed.' }
Add-Type -Path $library

# The password goes to this server, so an unknown certificate stops the script instead of being accepted.
Add-Type -TypeDefinition @'
using System.Net.Security;
using System.Security.Cryptography.X509Certificates;
public static class PinnedCertificate
{
    public static string Expected = "";
    public static string Seen = "";
    public static bool Check(object sender, X509Certificate certificate, X509Chain chain, SslPolicyErrors errors)
    {
        Seen = certificate.GetCertHashString();
        return errors == SslPolicyErrors.None || string.Equals(Seen, Expected, System.StringComparison.OrdinalIgnoreCase);
    }
    public static void Use(string expected)
    {
        Expected = expected;
        System.Net.ServicePointManager.ServerCertificateValidationCallback = Check;
    }
}
'@
[PinnedCertificate]::Use((([string]$config.certThumbprint) -replace '\s', ''))
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

if ($ForgetPassword -and (Test-Path $passwordFile)) { Remove-Item -LiteralPath $passwordFile -WhatIf:$false }
$isNewPassword = -not (Test-Path $passwordFile)
if ($isNewPassword) {
    $secure = Read-Host "Web Deploy password of $($config.user)" -AsSecureString
    $password = (New-Object System.Net.NetworkCredential('', $secure)).Password
}
else { $password = Read-SavedPassword $passwordFile }

$destination = New-Object Microsoft.Web.Deployment.DeploymentBaseOptions
$destination.ComputerName = "https://$($config.server):8172/msdeploy.axd?site=$($config.site)"
$destination.AuthenticationType = 'Basic'
$destination.UserName = $config.user
$destination.Password = $password

$sync = New-Object Microsoft.Web.Deployment.DeploymentSyncOptions
$sync.WhatIf = -not $PSCmdlet.ShouldProcess("$($config.site) on $($config.server)", 'Web Deploy')
$sync.DoNotDelete = -not $DeleteExtra

$source = $null
try {
    $source = [Microsoft.Web.Deployment.DeploymentManager]::CreateObject('iisApp', $siteDir)
    $changes = $source.SyncTo('iisApp', $config.site, $destination, $sync)
}
catch {
    $seen = [PinnedCertificate]::Seen
    if ($seen -and $seen -ne [PinnedCertificate]::Expected) { Write-Warning "Certificate of the server: $seen. Compare it with the one on the server before putting it in certThumbprint." }
    throw
}
finally {
    if ($source) { $source.Dispose() }
}
$changes | Select-Object ObjectsAdded, ObjectsUpdated, ObjectsDeleted, BytesCopied, Errors, Warnings | Format-List
if ($changes.Errors -gt 0) { throw 'Web Deploy reported errors.' }
if ($isNewPassword) { Save-Password $passwordFile $password }
if ($sync.WhatIf) { return }

# What the browser needs most: isolation, and the frame policy of the embed page.
$page = Invoke-WebRequest -Uri "$($config.url)/embed.html" -UseBasicParsing -TimeoutSec 60
$policy = [string]$page.Headers['Content-Security-Policy']
if ($page.Headers['Cross-Origin-Embedder-Policy'] -ne 'require-corp' -or $policy -notmatch 'frame-ancestors') {
    throw "$($config.url) answers, but without the headers of web.config."
}
Write-Host "Published: $($config.url)" -ForegroundColor Green
