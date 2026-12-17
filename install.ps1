#requires -Version 5.1
<#
    CFMod — лаунчер установщика.
    Находит Node.js не ниже требуемой версии или скачивает официальную
    portable-сборку, проверяет SHA-256 и запускает installer/index.js.
    Никаких серверных процессов не запускает и не завершает.
#>
param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$RemainingArgs
)

$ErrorActionPreference = 'Stop'
if ($null -eq $RemainingArgs) { $RemainingArgs = @() }
$Root = $PSScriptRoot
$Cli = Join-Path $Root 'installer/index.js'

$constantsPath = Join-Path $Root 'installer/lib/constants.js'
if (-not (Test-Path -LiteralPath $constantsPath)) { throw 'Не найден installer/lib/constants.js' }
$source = Get-Content -LiteralPath $constantsPath -Raw -Encoding UTF8

function Get-ConstString([string]$Name) {
    $pattern = $Name + '\s*:\s*"([^"]+)"'
    $match = [regex]::Match($source, $pattern)
    if (-not $match.Success) { throw "Не удалось прочитать $Name из constants.js" }
    return $match.Groups[1].Value
}

function Join-Url([string]$Base, [string]$Suffix) {
    return ($Base.TrimEnd('/') + '/' + $Suffix.TrimStart('/'))
}

function Get-NodeMajor([string]$Exe) {
    try {
        $text = (& $Exe --version 2>$null | Select-Object -Last 1)
        if ($text -match '^v(\d+)\.') { return [int]$Matches[1] }
        return 0
    } catch {
        return 0
    }
}

$nodeIndex = Get-ConstString 'nodeIndex'
$nodeDistBase = Get-ConstString 'nodeDistBase'
$minMatch = [regex]::Match($source, 'MIN_NODE_MAJOR\s*=\s*(\d+)')
if (-not $minMatch.Success) { throw 'Не удалось прочитать MIN_NODE_MAJOR из constants.js' }
$minMajor = [int]$minMatch.Groups[1].Value

$archName = switch ($env:PROCESSOR_ARCHITECTURE) {
    'ARM64' { 'arm64' }
    'AMD64' { 'x64' }
    default { throw 'Поддерживаются только Windows x64 и ARM64' }
}
$key = "win-$archName-zip"

$nodeExe = ''
$cached = Get-ChildItem -LiteralPath (Join-Path $Root '.installer-cache/tools') -Filter 'node.exe' -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { (Get-NodeMajor $_.FullName) -ge $minMajor } |
    Select-Object -First 1
if ($cached) { $nodeExe = $cached.FullName }

if (-not $nodeExe) {
    $system = Get-Command node -ErrorAction SilentlyContinue
    if ($system -and $system.Source -and (Get-NodeMajor $system.Source) -ge $minMajor) {
        $nodeExe = $system.Source
    }
}

if (-not $nodeExe) {
    Write-Host "Node.js не найден или его версия ниже $minMajor. Загружаем официальную portable-сборку..."
    $index = Invoke-RestMethod -Uri $nodeIndex -UseBasicParsing
    $candidates = @($index | Where-Object {
        if (-not $_.lts) { return $false }
        if ($_.version -notmatch '^v(\d+)') { return $false }
        return ([int]$Matches[1] -ge $minMajor)
    })
    if ($candidates.Count -eq 0) { throw "В манифесте Node.js не найдена LTS версии не ниже $minMajor" }

    $release = $candidates[0]
    $version = [string]$release.version
    $archive = "node-$version-win-$archName.zip"
    $files = @($release.files)
    if ($files.Count -gt 0 -and -not ($files -contains $key -or $files -contains $archive)) {
        throw "В манифесте Node.js нет архива для $key"
    }

    $versionBase = Join-Url $nodeDistBase $version
    $shaText = (Invoke-WebRequest -Uri (Join-Url $versionBase 'SHASUMS256.txt') -UseBasicParsing).Content
    $shaLine = @($shaText -split "`r?`n" | Where-Object {
        $_ -match ('^\s*([0-9a-fA-F]{64})\s+\*?' + [regex]::Escape($archive))
    } | Select-Object -First 1)
    if ($shaLine.Count -eq 0) { throw "В SHASUMS256.txt нет суммы для $archive" }
    $expected = ($shaLine[0] -replace '^\s*([0-9a-fA-F]{64})\s+.*$', '$1').ToLowerInvariant()

    $downloads = Join-Path $Root '.installer-cache/downloads'
    $tools = Join-Path $Root '.installer-cache/tools'
    New-Item -ItemType Directory -Force -Path $downloads, $tools | Out-Null
    $archivePath = Join-Path $downloads $archive
    if (-not (Test-Path -LiteralPath $archivePath)) {
        Invoke-WebRequest -Uri (Join-Url $versionBase $archive) -OutFile $archivePath -UseBasicParsing
    }
    $actual = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw 'SHA-256 архива Node.js не совпал с SHASUMS256.txt' }

    $unpackDir = Join-Path $tools "node-$version-win-$archName"
    if (-not (Test-Path -LiteralPath (Join-Path $unpackDir 'node.exe'))) {
        if (Test-Path -LiteralPath $unpackDir) { Remove-Item -LiteralPath $unpackDir -Recurse -Force }
        Expand-Archive -LiteralPath $archivePath -DestinationPath $unpackDir -Force
    }
    $found = Get-ChildItem -LiteralPath $unpackDir -Filter 'node.exe' -Recurse -File | Select-Object -First 1
    if (-not $found) { throw 'В архиве Node.js не найден node.exe' }
    $nodeExe = $found.FullName
}

$env:PATH = (Split-Path -Parent $nodeExe) + ';' + $env:PATH
Write-Host "CFMod: установка из $Root"
Write-Host "Используемый Node.js: $nodeExe"

$code = 1
try {
    & $nodeExe $Cli --root $Root @RemainingArgs
    $code = $LASTEXITCODE
    if ($null -eq $code) { $code = 1 }
} catch {
    Write-Host "Не удалось выполнить установку CFMod: $($_.Exception.Message)"
    $code = 1
}

if ([Environment]::UserInteractive -and $env:CFMOD_NO_PAUSE -ne '1') {
    Write-Host ''
    Read-Host 'Нажмите Enter, чтобы закрыть окно' | Out-Null
}
exit $code
