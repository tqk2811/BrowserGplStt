<#
.SYNOPSIS
    Creates the IIS site once. Run it ON THE SERVER as Administrator; afterwards deploy.ps1 fills the site.

.DESCRIPTION
    Creates a folder, an app pool without .NET and a site, all named after -Site. Existing sites are never changed.
    -LikeSite copies the bindings (protocol, address, port, certificate) of another site, with the new host name.
    Without it the site listens on http port 80.

.EXAMPLE
    .\setup-iis.ps1 -HostName stt.example.com -WhatIf
    .\setup-iis.ps1 -HostName stt.example.com -LikeSite 'Other.Site'
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)] [ValidatePattern('^[A-Za-z0-9.-]+$')] [string]$HostName,
    [ValidatePattern('^[\w.-]+$')] [string]$Site = 'BrowserGplStt',
    [string]$Folder,
    [string]$LikeSite
)

$ErrorActionPreference = 'Stop'
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run this as Administrator.' }
Import-Module WebAdministration
if (-not $Folder) { $Folder = "$env:SystemDrive\inetpub\$Site" }

if (Get-Website | Where-Object Name -eq $Site) { throw "The site '$Site' exists already; nothing was changed." }
if (Test-Path "IIS:\AppPools\$Site") { throw "The app pool '$Site' exists already; nothing was changed." }
if (Get-WebBinding | Where-Object { ($_.bindingInformation -split ':')[-1] -eq $HostName }) { throw "Another site already uses $HostName; nothing was changed." }

$bindings = @([pscustomobject]@{ Protocol = 'http'; Address = '*'; Port = 80; SslFlags = 0; Hash = ''; Store = '' })
if ($LikeSite) {
    if (-not (Get-Website | Where-Object Name -eq $LikeSite)) { throw "There is no site '$LikeSite'." }
    $bindings = @(Get-WebBinding -Name $LikeSite | Where-Object { $_.protocol -in 'http', 'https' } | ForEach-Object {
        # address:port:host; an IPv6 address has colons of its own
        $parts = $_.bindingInformation -split ':'
        [pscustomobject]@{
            Protocol = $_.protocol
            Address = $parts[0..($parts.Count - 3)] -join ':'
            Port = [int]$parts[-2]
            SslFlags = [int]$_.sslFlags
            Hash = $_.certificateHash
            Store = $_.certificateStoreName
        }
    } | Sort-Object Protocol, Address, Port -Unique)
    if ($bindings.Count -eq 0) { throw "'$LikeSite' has no http or https binding." }
}
$bindings | Format-Table -AutoSize | Out-Host
if (-not $PSCmdlet.ShouldProcess("$Site ($HostName) in $Folder", 'Create IIS site')) { return }

New-Item -ItemType Directory -Force $Folder | Out-Null
New-WebAppPool -Name $Site | Out-Null
Set-ItemProperty "IIS:\AppPools\$Site" -Name managedRuntimeVersion -Value ''
$first = $bindings[0]
New-Website -Name $Site -PhysicalPath $Folder -ApplicationPool $Site -HostHeader $HostName -IPAddress $first.Address -Port $first.Port -Ssl:($first.Protocol -eq 'https') -SslFlags $first.SslFlags | Out-Null
foreach ($binding in $bindings | Select-Object -Skip 1) {
    New-WebBinding -Name $Site -Protocol $binding.Protocol -IPAddress $binding.Address -Port $binding.Port -HostHeader $HostName -SslFlags $binding.SslFlags
}
foreach ($binding in $bindings | Where-Object { $_.Protocol -eq 'https' -and $_.Hash -and ($_.SslFlags -band 1) }) {
    # Only bindings with their own host name (SNI) need a certificate each; the others share the one of the port.
    (Get-WebBinding -Name $Site -Protocol https -Port $binding.Port -HostHeader $HostName).AddSslCertificate($binding.Hash, $binding.Store)
}
& icacls $Folder /grant 'IIS_IUSRS:(OI)(CI)RX' 'IUSR:(OI)(CI)RX' /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls failed ($LASTEXITCODE)." }
Get-WebBinding -Name $Site | Format-Table protocol, bindingInformation, sslFlags -AutoSize
Write-Host "Created. Now run deploy.ps1 on the development machine." -ForegroundColor Green
