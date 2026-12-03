# Copyright (c) 2026 Randy Northrup. All rights reserved.
# SPDX-License-Identifier: MIT
#
# Register (or remove) the Chrome Control MCP browser-control native messaging host for
# Chrome on the current user. Chrome launches the host named here whenever the
# extension calls chrome.runtime.connectNative("com.chromecontrolmcp.browser").
#
# Usage:
#   ./register_native_host.ps1 [-ExtensionId <id>] [-ExePath <path-to-chrome_control_mcp.exe>]
#   ./register_native_host.ps1 -Unregister
#
# ExtensionId defaults to the pinned project id; pass it only for an unpacked
# build with different public manifest identity, in which case the id is shown on chrome://extensions
# after you load the unpacked extension from browser/extension. ExePath defaults to
# the built Debug binary beside this repo; pass it explicitly for a Release/installed
# build.

[CmdletBinding(DefaultParameterSetName = "Register")]
param(
    # Defaults to the pinned production extension id (browser/extension/manifest.json "key").
    # Pass a different id only when testing a different public manifest identity.
    [Parameter(ParameterSetName = "Register")]
    [string]$ExtensionId = "iojehhmnaigcejfcpmilpclmeljhlkaa",

    # The same extension installed from the Chrome Web Store has an id of its own,
    # fixed by the store; both may launch the host.
    [Parameter(ParameterSetName = "Register")]
    [string]$StoreExtensionId = "mbkacllnbffbadcajpkkpelifdkfgcbd",

    # Validation runs only at binding time, so an omitted -ExePath still takes the
    # documented Debug default below while an explicitly-passed empty value fails
    # closed instead of being silently redirected to that default.
    [Parameter(ParameterSetName = "Register")]
    [ValidateNotNullOrEmpty()]
    [string]$ExePath,

    [Parameter(ParameterSetName = "Unregister", Mandatory = $true)]
    [switch]$Unregister,

    # Where the native-messaging-host key lives. Overridable for one reason: the guard test
    # must be able to register into a scratch key instead of saving, clobbering and restoring
    # the developer's own live Chrome registration -- a test that has to put back what it
    # broke leaves the machine broken whenever it is interrupted. Production never passes it.
    [ValidateNotNullOrEmpty()]
    [string]$RegistryRoot = "HKCU:\Software\Google\Chrome\NativeMessagingHosts"
)

$ErrorActionPreference = "Stop"
# A missing variable or property must be an error here, never a silent empty string
# that gets written into the manifest or the registry as if it were a real value.
Set-StrictMode -Version Latest

function Assert-LocalExecutablePath {
    param([Parameter(Mandatory)][string]$CandidatePath)

    if ($CandidatePath.StartsWith("\\")) {
        throw "Host executable must be a local path, not a UNC/device path: $CandidatePath"
    }
    $candidateRoot = [System.IO.Path]::GetPathRoot($CandidatePath)
    $driveType = [System.IO.DriveType]::Unknown
    try {
        $driveType = (New-Object System.IO.DriveInfo($candidateRoot)).DriveType
    }
    catch {
        $driveType = [System.IO.DriveType]::Unknown
    }
    if ($driveType -ne [System.IO.DriveType]::Fixed -and
        $driveType -ne [System.IO.DriveType]::Removable) {
        throw ("Host executable must live on a local volume; '$candidateRoot' is a $driveType drive: " +
            $CandidatePath)
    }
}

$HostName = "com.chromecontrolmcp.browser"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ManifestPath = Join-Path $ScriptDir "$HostName.json"
# Per-user registration only. Constraining the override to HKCU: without traversal or
# wildcards means a mistyped or injected root cannot turn this into a machine-wide write
# under HKLM or a wildcard deletion of sibling keys.
if ($RegistryRoot -notmatch '\AHKCU:\\' -or
    $RegistryRoot -match '[*?\[]' -or
    $RegistryRoot -match '(^|[\\/])\.\.([\\/]|$)') {
    throw "RegistryRoot must be a literal path under HKCU: (per-user registration), got: $RegistryRoot"
}
$RegKey = $RegistryRoot.TrimEnd('\') + "\" + $HostName

if ($Unregister) {
    if (Test-Path -LiteralPath $RegKey) {
        Remove-Item -LiteralPath $RegKey -Force
        Write-Host "Removed registry key $RegKey"
    }
    else {
        Write-Host "Registry key $RegKey not present; nothing to remove."
    }
    return
}

# Resolve the host executable.
if (-not $ExePath) {
    $ExePath = Join-Path $ScriptDir "..\..\build\Debug\chrome_control_mcp.exe"
}
$ExePath = [System.IO.Path]::GetFullPath($ExePath)
# Chrome re-resolves this path on every launch, so it must name a local file this
# machine owns -- a UNC share would let a remote host supply the native host binary.
Assert-LocalExecutablePath -CandidatePath $ExePath
# -LiteralPath so a wildcard cannot satisfy the guard while the unexpanded literal
# is what gets written, and -PathType Leaf so a directory is not accepted as the
# executable. Otherwise a registration Chrome can never launch is reported as success.
if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    throw "Host executable not found: $ExePath (build chrome_control_mcp, or pass -ExePath)."
}
# Resolve any NTFS symlink or directory junction along the path and re-verify that the
# final target also resides on a local volume.
$exeItem = Get-Item -LiteralPath $ExePath
if ($exeItem.LinkType) {
    $resolvedTarget = $exeItem.ResolveLinkTarget($true)
    if ($resolvedTarget) {
        Assert-LocalExecutablePath -CandidatePath $resolvedTarget.FullName
    }
}

# Normalize the extension ids (accept a bare id or a full chrome-extension:// origin).
$id = $ExtensionId.Trim()
$id = $id -replace "^chrome-extension://", ""
$id = $id.TrimEnd("/")
$storeId = $StoreExtensionId.Trim()
# -cnotmatch with \A...\z, not ^...$: PowerShell's default matching is case-insensitive and
# .NET '$' permits a trailing newline. Validate the exact canonical value that gets written.
foreach ($candidate in @($id, $storeId)) {
    if ($candidate -cnotmatch "\A[a-p]{32}\z") {
        throw "Extension id '$candidate' does not look like a 32-char lower-case Chrome extension id."
    }
}
$origins = @(@("chrome-extension://$id/", "chrome-extension://$storeId/") | Select-Object -Unique)

# Write the manifest with the concrete path + allowed origin. Native messaging
# manifests require forward or escaped-backslash paths; ConvertTo-Json escapes them.
$manifest = [ordered]@{
    name = $HostName
    description = "Chrome Control MCP browser-control native messaging host"
    path = $ExePath
    type = "stdio"
    allowed_origins = $origins
}
# Stage to a unique sibling and rename over the target only after the staged bytes parse:
# an interrupted or failed write must leave the previous good manifest intact rather
# than a truncated file Chrome refuses to parse. Always write UTF-8 without a BOM so both
# Windows PowerShell 5.1 and PowerShell 7 produce JSON Chrome's parser accepts.
$ManifestTemp = "$ManifestPath.$([guid]::NewGuid().ToString('N')).tmp"
try {
    $manifestJson = ($manifest | ConvertTo-Json -Depth 4) + [Environment]::NewLine
    [System.IO.File]::WriteAllText($ManifestTemp, $manifestJson, [System.Text.UTF8Encoding]::new($false))
    $null = Get-Content -Raw -LiteralPath $ManifestTemp | ConvertFrom-Json
    Move-Item -LiteralPath $ManifestTemp -Destination $ManifestPath -Force
}
finally {
    # Cleanup must never replace the failure that brought us here. With $ErrorActionPreference
    # "Stop" a staging file that cannot be removed (still locked, denied) would throw from the
    # finally block and become the error the operator sees -- hiding the real one, which is the
    # write or the parse that actually failed. A leftover temp file is reported, not raised.
    try {
        if (Test-Path -LiteralPath $ManifestTemp) {
            Remove-Item -LiteralPath $ManifestTemp -Force
        }
    }
    catch {
        Write-Warning "Could not remove staging file ${ManifestTemp}: $($_.Exception.Message)"
    }
}
Write-Host "Wrote host manifest: $ManifestPath"

# Point Chrome at the manifest for this user.
New-Item -Path $RegKey -Force | Out-Null
Set-ItemProperty -LiteralPath $RegKey -Name "(Default)" -Value $ManifestPath

# Read back both writes before claiming success: the manifest has to hold the exact
# path and origin that were validated above, and the registry provider has to have
# resolved "(Default)" to the key's default value rather than a literally-named one.
$written = Get-Content -Raw -LiteralPath $ManifestPath | ConvertFrom-Json
$writtenOrigins = @($written.allowed_origins) -join ","
if ($written.path -ne $ExePath -or $writtenOrigins -ne ($origins -join ",")) {
    throw "Host manifest read-back mismatch in ${ManifestPath}: path='$($written.path)' allowed_origins='$writtenOrigins'"
}
if ((Get-ItemProperty -LiteralPath $RegKey).'(default)' -ne $ManifestPath) {
    throw "Registry default value did not take: $RegKey"
}
Write-Host "Registered $HostName -> $ManifestPath"
Write-Host "Reload the extension (or restart Chrome), then click the toolbar button to ping the host."
