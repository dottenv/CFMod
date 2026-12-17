#requires -Version 5.1
<#
    CFMod Local — приложение в системном трее.
    Держит локальный сервер и туннели CloudPub (clo run) без системной службы:
    не используются системные службы и права администратора не требуются.
    Используются только стандартный PowerShell и .NET (Windows.Forms, Drawing).
#>

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'Stop'

# Корень продукта — каталог этого скрипта.
$root = $PSScriptRoot
$configPath = Join-Path $root 'installer.local.json'
$serverScript = Join-Path $root 'src\index.js'
$checkIntervalMs = 5000
$healthUrl = 'http://127.0.0.1:8100/api/health'
# Корень требует cookie QR-входа, поэтому доступность проверяем по публичному манифесту.
$webUrl = 'http://127.0.0.1:8080/manifest.webmanifest'

$script:serverProcess = $null
$script:tunnelProcess = $null
$script:exiting = $false

# --- Вспомогательные функции -------------------------------------------------

function Read-ProductConfig {
    if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
        throw "Не найден файл конфигурации: $configPath"
    }
    # В конфиге могут быть секреты — читаем его только в память, никуда не пишем и не логируем.
    $raw = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8
    return ($raw | ConvertFrom-Json)
}

function Get-StepValue([object]$Config, [string]$Name) {
    $steps = $Config.steps
    if ($null -eq $steps) { return $null }
    $prop = $steps.PSObject.Properties[$Name]
    if ($null -eq $prop) { return $null }
    return $prop.Value.value
}

function Get-NonEmptyString($Value) {
    if ($null -eq $Value) { return '' }
    $text = [string]$Value
    return $text.Trim()
}

function Get-PublicUrls([object]$Config) {
    $api = Get-NonEmptyString $Config.cloudpub.apiPublicUrl
    $web = Get-NonEmptyString $Config.cloudpub.webClientPublicUrl

    if (-not $api) {
        $api = Get-NonEmptyString (Get-StepValue $Config 'cloudpub-register').url
    }
    if (-not $api) {
        # Резервный источник — строка регистрации вида "... -> https://...".
        $register = Get-StepValue $Config 'cloudpub-register'
        $stdout = Get-NonEmptyString $register.stdout
        if ($stdout -match '->\s*(https://[^\s:]+)(?::\d+)?') { $api = $Matches[1] }
    }
    if (-not $web) {
        $web = Get-NonEmptyString (Get-StepValue $Config 'cloudpub-register-web').url
    }
    if (-not $web) {
        $webRegister = Get-StepValue $Config 'cloudpub-register-web'
        $webStdout = Get-NonEmptyString $webRegister.stdout
        if ($webStdout -match '->\s*(https://[^\s:]+)(?::\d+)?') { $web = $Matches[1] }
    }
    return @{ Api = $api; Web = $web }
}

function Resolve-NodePath([object]$Config) {
    $configured = Get-NonEmptyString (Get-StepValue $Config 'node').path
    if ($configured -and (Test-Path -LiteralPath $configured -PathType Leaf)) { return $configured }

    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }
    if ($configured) { return $configured }
    return 'node'
}

function Resolve-CloPath([object]$Config) {
    $steps = $Config.steps
    if ($null -ne $steps) {
        foreach ($prop in $steps.PSObject.Properties) {
            if ($prop.Name -like 'clo:*') {
                $candidate = Get-NonEmptyString $prop.Value.value.path
                if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
            }
        }
    }

    $cacheDir = Join-Path $root '.installer-cache\tools'
    if (Test-Path -LiteralPath $cacheDir -PathType Container) {
        $found = Get-ChildItem -LiteralPath $cacheDir -Directory -Filter 'clo-*' -ErrorAction SilentlyContinue |
            ForEach-Object { Join-Path $_.FullName 'clo.exe' } |
            Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
            Select-Object -First 1
        if ($found) { return $found }
    }
    return 'clo.exe'
}

function Test-LocalEndpoint([string]$Url) {
    try {
        # Короткий таймаут, чтобы опрос раз в 5 секунд не блокировал UI.
        $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
        return ([int]$response.StatusCode -lt 400)
    } catch {
        return $false
    }
}

function Test-ProcessAlive($Process) {
    if ($null -eq $Process) { return $false }
    if ($Process.HasExited) { return $false }
    return $true
}

function Stop-ChildProcess([ref]$ProcessRef, [string]$Label) {
    $proc = $ProcessRef.Value
    if ($null -eq $proc) { return }
    try {
        if (-not $proc.HasExited) {
            # Stop-Process с деревом завершает и потомков (например, дочерние процессы clo).
            Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
            $proc.WaitForExit(3000) | Out-Null
        }
    } catch {
        # Завершение best-effort: сообщения об ошибке не выводим.
    }
    $ProcessRef.Value = $null
}

function Start-ServerProcess {
    # Единый локальный Node-процесс: он слушает и :8100 (API), и :8080 (веб-панель).
    # Отдельный веб-процесс не запускается — веб-хост живёт внутри src/index.js.
    if (-not (Test-Path -LiteralPath $serverScript -PathType Leaf)) { return }
    # Сервер уже запущен (например, вручную) — второй экземпляр не нужен.
    if (Test-LocalEndpoint $healthUrl) { return }
    try {
        $arguments = @('"' + $serverScript + '"')
        $script:serverProcess = Start-Process -FilePath $script:NodePath -ArgumentList $arguments `
            -WorkingDirectory $root -WindowStyle Hidden -PassThru
    } catch {
        $script:serverProcess = $null
    }
}

function Test-CloAvailable {
    # CloudPub CLI мог не установиться (--skip-cloudpub) или кэш удалили:
    # отсутствие clo не должно ронять трей и локальный сервер.
    if (-not $script:CloPath) { return $false }
    if (Test-Path -LiteralPath $script:CloPath -PathType Leaf) { return $true }
    $cmd = Get-Command $script:CloPath -ErrorAction SilentlyContinue
    return [bool]($cmd -and $cmd.Source)
}

$script:tunnelLog = Join-Path $root 'cfmod-tunnel.log'
$script:tunnelLogStamp = [datetime]::MinValue
$script:tunnelAuthError = $false

function Start-TunnelProcess {
    if (-not (Test-CloAvailable)) { return }
    try {
        # Лог нужен, чтобы показать причину, когда туннели не поднимаются.
        if ((Test-Path -LiteralPath $script:tunnelLog) -and (Get-Item $script:tunnelLog).Length -gt 2MB) {
            Remove-Item -LiteralPath $script:tunnelLog -Force -ErrorAction SilentlyContinue
        }
        $arguments = @('run')
        $script:tunnelProcess = Start-Process -FilePath $script:CloPath -ArgumentList $arguments `
            -WorkingDirectory $root -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput $script:tunnelLog `
            -RedirectStandardError (Join-Path $root 'cfmod-tunnel.err.log')
    } catch {
        $script:tunnelProcess = $null
    }
}

function Update-TunnelAuthState {
    # Читаем только хвост изменившегося лога: clo run переподключается сам,
    # а пользователю нужен один понятный повод, а не поток ошибок.
    if (-not (Test-Path -LiteralPath $script:tunnelLog)) { return }
    try {
        $item = Get-Item -LiteralPath $script:tunnelLog
        if ($item.LastWriteTime -eq $script:tunnelLogStamp) { return }
        $script:tunnelLogStamp = $item.LastWriteTime
        $tail = (Get-Content -LiteralPath $script:tunnelLog -Tail 10 -ErrorAction Stop) -join "`n"
        $bad = $tail -match 'Неверный ключ API|AuthFailed|Unauthorized'
        if ($bad -and -not $script:tunnelAuthError) {
            $script:tunnelAuthError = $true
            try {
                $script:NotifyIcon.ShowBalloonTip(7000, 'CloudPub',
                    'Неверный ключ API: туннели не работают. Получите новый ключ в кабинете CloudPub и запустите install.ps1.',
                    [System.Windows.Forms.ToolTipIcon]::Warning)
            } catch { }
        } elseif (-not $bad) {
            $script:tunnelAuthError = $false
        }
    } catch { }
}

function Restart-Server {
    # Перезапуск локального сервера: останавливаем текущий процесс и поднимаем заново.
    Stop-ChildProcess ([ref]$script:serverProcess) 'сервера'
    Start-ServerProcess
    Update-TrayIcon
}

function Restart-Tunnels {
    # Перезапуск туннелей: корректно завершаем текущий clo run и запускаем заново.
    Stop-ChildProcess ([ref]$script:tunnelProcess) 'туннелей'
    Start-TunnelProcess
    Update-TrayIcon
}

function Get-StatusText {
    if ($script:exiting) { return 'CFMod Local: выход' }
    $apiUp = Test-LocalEndpoint $healthUrl
    $webUp = Test-LocalEndpoint $webUrl
    # Без установленного clo туннели не обязательны: сервер работает локально.
    $tunnelUp = (-not (Test-CloAvailable)) -or
        ((Test-ProcessAlive $script:tunnelProcess) -and (-not $script:tunnelAuthError))

    if ($apiUp -and $webUp -and $tunnelUp) {
        return 'CFMod Local: работает (сервер, веб-панель и туннели активны)'
    }
    if ($script:tunnelAuthError) {
        return 'CFMod Local: сервер работает, туннели не авторизованы (ключ CloudPub)'
    }
    return 'CFMod Local: проблема — проверьте сервер и туннели'
}

function Limit-Text([string]$Value, [int]$Max) {
    # Windows жёстко ограничивает NotifyIcon.Text 63 символами.
    # Превышение роняет весь скрипт до запуска сервера и clo run.
    $text = [string]$Value
    if ($text.Length -gt $Max) { return $text.Substring(0, $Max) }
    return $text
}

function Update-TrayIconCore {
    $apiUp = Test-LocalEndpoint $healthUrl
    $webUp = Test-LocalEndpoint $webUrl
    $tunnelUp = (-not (Test-CloAvailable)) -or
        ((Test-ProcessAlive $script:tunnelProcess) -and (-not $script:tunnelAuthError))

    if ($apiUp -and $webUp -and $tunnelUp) {
        $color = [System.Drawing.Color]::Green
        $status = 'Работают сервер, веб-панель и туннели'
    } elseif ($apiUp -and $webUp -and $script:tunnelAuthError) {
        $color = [System.Drawing.Color]::Orange
        $status = 'Сервер работает, туннели: неверный ключ CloudPub'
    } else {
        $color = [System.Drawing.Color]::Red
        $status = 'Проблема: сервер, веб-панель или туннели недоступны'
    }

    if ($script:IconBitmap) { $script:IconBitmap.Dispose() }
    $script:IconBitmap = New-Object System.Drawing.Bitmap 16, 16
    $graphics = [System.Drawing.Graphics]::FromImage($script:IconBitmap)
    try {
        $graphics.Clear($color)
    } finally {
        $graphics.Dispose()
    }
    $handle = $script:IconBitmap.GetHicon()
    try {
        $newIcon = [System.Drawing.Icon]::FromHandle($handle)
        if ($script:NotifyIcon.Icon) { $script:NotifyIcon.Icon.Dispose() }
        $script:NotifyIcon.Icon = $newIcon
    } finally {
        # Деструктор иконки Windows после создания managed-иконки больше не нужен.
        [void][NativeMethods]::DestroyIcon($handle)
    }

    # Веб-панель — это тот же локальный Node-процесс src/index.js (порт 8080),
    # отдельного веб-процесса НЕТ. Полные адреса уходят в balloon-подсказку,
    # а короткая строка — в Text, который ограничен 63 символами.
    $statusLine = "CFMod Local: $status"
    $apiLine = "API: $($script:PublicApiUrl)"
    $webLine = "Веб-панель: $($script:PublicWebUrl)"
    $fullText = "$statusLine`n$apiLine`n$webLine"
    $script:NotifyIcon.BalloonTipTitle = 'CFMod Local'
    $script:NotifyIcon.BalloonTipText = Limit-Text $fullText 255
    $script:NotifyIcon.Text = Limit-Text $statusLine 63
}

function Update-TrayIcon {
    # Ошибка отрисовки иконки не должна останавливать сервер и туннели.
    try { Update-TrayIconCore } catch { }
}

function Open-WebClient {
    # Открываем именно веб-панель через её публичный URL (туннель на локальный :8080).
    $url = $script:PublicWebUrl
    if (-not $url) { return }
    Start-Process $url
}

# --- Инициализация -----------------------------------------------------------

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NativeMethods {
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool DestroyIcon(IntPtr hIcon);
}
'@ -ErrorAction SilentlyContinue

$config = Read-ProductConfig
$urls = Get-PublicUrls $config
$script:PublicApiUrl = $urls.Api
$script:PublicWebUrl = $urls.Web
$script:NodePath = Resolve-NodePath $config
$script:CloPath = Resolve-CloPath $config

$script:IconBitmap = $null
$script:NotifyIcon = New-Object System.Windows.Forms.NotifyIcon
$script:NotifyIcon.Icon = [System.Drawing.SystemIcons]::Information
$script:NotifyIcon.Visible = $true
$script:NotifyIcon.Text = 'CFMod Local: запуск'

$contextMenu = New-Object System.Windows.Forms.ContextMenuStrip
[void]$contextMenu.Items.Add('Открыть веб-клиент', $null, { Open-WebClient })
[void]$contextMenu.Items.Add('Перезапустить туннели', $null, { Restart-Tunnels })
[void]$contextMenu.Items.Add('Перезапустить сервер', $null, { Restart-Server })
[void]$contextMenu.Items.Add('Выход', $null, {
    $script:exiting = $true
    $script:NotifyIcon.Visible = $false
    Stop-ChildProcess ([ref]$script:tunnelProcess) 'туннелей'
    Stop-ChildProcess ([ref]$script:serverProcess) 'сервера'
    [System.Windows.Forms.Application]::ExitThread()
})
$script:NotifyIcon.ContextMenuStrip = $contextMenu

# Сначала поднимаем сервисы: даже сбой иконки не должен оставить туннели offline.
Start-ServerProcess
Start-TunnelProcess
Update-TrayIcon
try { $script:NotifyIcon.ShowBalloonTip(5000) } catch { }

# --- Цикл опроса -------------------------------------------------------------

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = $checkIntervalMs
$timer.Add_Tick({
    if ($script:exiting) { return }
    Update-TunnelAuthState

    # Если API или веб-панель не отвечают — перезапускаем тот же самый Node-процесс:
    # он один обслуживает :8100 и :8080, отдельного веб-процесса не существует.
    if ((-not (Test-LocalEndpoint $healthUrl)) -or (-not (Test-LocalEndpoint $webUrl))) {
        if (-not (Test-ProcessAlive $script:serverProcess)) {
            Start-ServerProcess
        }
    }

    # clo run не должен требовать админку: если процесс умер — просто поднимаем заново.
    if (-not (Test-ProcessAlive $script:tunnelProcess)) {
        Start-TunnelProcess
    }

    Update-TrayIcon
})
$timer.Start()

try {
    [System.Windows.Forms.Application]::Run()
} finally {
    $script:exiting = $true
    $timer.Stop()
    $timer.Dispose()
    Stop-ChildProcess ([ref]$script:tunnelProcess) 'туннелей'
    Stop-ChildProcess ([ref]$script:serverProcess) 'сервера'
    $script:NotifyIcon.Visible = $false
    $script:NotifyIcon.Dispose()
    if ($script:IconBitmap) { $script:IconBitmap.Dispose() }
    $contextMenu.Dispose()
}
