[CmdletBinding()]
param(
    [ValidateSet('Debug', 'Release', 'RelWithDebInfo')]
    [string]$Configuration = 'Release',
    [string]$BuildDirectory = 'build',
    [string]$QtRoot = '',
    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$buildPath = if ([IO.Path]::IsPathRooted($BuildDirectory)) {
    [IO.Path]::GetFullPath($BuildDirectory)
}
else {
    Join-Path $repoRoot $BuildDirectory
}
$isWindowsPlatform = [Runtime.InteropServices.RuntimeInformation]::IsOSPlatform(
    [Runtime.InteropServices.OSPlatform]::Windows
)

if (-not $QtRoot -and $env:QTDIR) {
    $QtRoot = $env:QTDIR
}
if ($isWindowsPlatform -and -not $QtRoot) {
    $candidates = Get-ChildItem -LiteralPath 'C:\Qt' -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^\d+\.\d+(\.\d+)?$' } |
        Sort-Object { [version]$_.Name } -Descending |
        ForEach-Object { Join-Path $_.FullName 'msvc2022_64' } |
        Where-Object { Test-Path -LiteralPath (Join-Path $_ 'lib\cmake\Qt6\Qt6Config.cmake') }
    $QtRoot = $candidates | Select-Object -First 1
}

if ($isWindowsPlatform -and (-not $QtRoot -or
        -not (Test-Path -LiteralPath (Join-Path $QtRoot 'lib\cmake\Qt6\Qt6Config.cmake')))) {
    throw 'Qt 6 MSVC 2022 x64 not found. Pass -QtRoot C:\path\to\Qt\<version>\msvc2022_64.'
}

$configureArguments = @('-S', $repoRoot, '-B', $buildPath, '-DBUILD_TESTING=ON')
if ($isWindowsPlatform) {
    $configureArguments += @('-G', 'Visual Studio 17 2022', '-A', 'x64')
}
else {
    $configureArguments += "-DCMAKE_BUILD_TYPE=$Configuration"
}
if ($QtRoot) {
    $configureArguments += "-DCMAKE_PREFIX_PATH=$QtRoot"
}

& cmake @configureArguments
if ($LASTEXITCODE -ne 0) { throw "CMake configure failed with exit code $LASTEXITCODE." }

& cmake --build $buildPath --config $Configuration --parallel
if ($LASTEXITCODE -ne 0) { throw "Build failed with exit code $LASTEXITCODE." }

if (-not $SkipTests) {
    & ctest --test-dir $buildPath -C $Configuration --output-on-failure
    if ($LASTEXITCODE -ne 0) { throw "Tests failed with exit code $LASTEXITCODE." }
}

$executable = if ($isWindowsPlatform) {
    Join-Path $buildPath "$Configuration\chrome_control_mcp.exe"
}
else {
    Join-Path $buildPath 'chrome_control_mcp'
}
Write-Output "MCP server: $executable"
