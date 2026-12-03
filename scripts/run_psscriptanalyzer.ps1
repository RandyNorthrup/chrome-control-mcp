# Copyright (c) 2026 Randy Northrup. All rights reserved.
# SPDX-License-Identifier: MIT

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$analyzerVersion = '1.24.0'
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$settingsPath = Join-Path $repoRoot 'PSScriptAnalyzerSettings.psd1'
$workerPath = Join-Path $PSScriptRoot 'run_psscriptanalyzer_worker.ps1'
$powerShellPath = (Get-Process -Id $PID).Path
$relativeFiles = @(& git -C $repoRoot ls-files -- '*.ps1' '*.psm1' '*.psd1')
if ($LASTEXITCODE -ne 0) {
    throw "Could not enumerate tracked PowerShell files (git exit $LASTEXITCODE)."
}

$targetPaths = @(
    foreach ($relativeFile in $relativeFiles) {
        $fullPath = Join-Path $repoRoot $relativeFile
        if (Test-Path -LiteralPath $fullPath) {
            $fullPath
        }
    }
)

# A fresh process per file isolates an upstream analyzer null-reference caused by shared
# module state while keeping the complete ruleset and tracked-file scope. Running workers
# in parallel preserves full isolation and cuts wall-clock time across all tracked scripts.
$results = @($targetPaths | ForEach-Object -ThrottleLimit 4 -Parallel {
        $output = & $using:powerShellPath -NoProfile -File $using:workerPath `
            -TargetPath $_ `
            -SettingsPath $using:settingsPath `
            -AnalyzerVersion $using:analyzerVersion 2>&1
        [pscustomobject]@{
            Path = $_
            ExitCode = $LASTEXITCODE
            Output = @($output)
        }
    })

$failed = $false
foreach ($result in $results) {
    foreach ($line in $result.Output) {
        if ($result.ExitCode -ne 0) {
            [Console]::Error.WriteLine("$line")
        }
        else {
            Write-Output "$line"
        }
    }
    if ($result.ExitCode -ne 0) {
        $failed = $true
    }
}
if ($failed) {
    exit 1
}

Write-Output "PSScriptAnalyzer passed for $($targetPaths.Count) tracked files."
