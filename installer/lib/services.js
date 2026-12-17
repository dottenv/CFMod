// Перезапуск локальных сервисов CFMod и ожидание готовности.
//
// Установщик обновляет код, расширение и адреса туннелей, поэтому старый
// процесс сервера нужно остановить и поднять заново. Чужие сервисы не
// трогаем: останавливаем только слушателей наших портов и процессы CFMod из
// корня установки.

import path from "node:path";
import { probeLocal } from "./health.js";
import { TRAY_SCRIPT } from "./constants.js";

const DEFAULT_WAIT_MS = 30_000;
const POLL_MS = 500;

/**
 * Полный путь к Windows PowerShell. В окружении без System32 в PATH
 * (`spawn powershell.exe` → ENOENT) это единственный надёжный способ.
 */
export function powershellPath(env = process.env, platform = process.platform) {
  if (platform !== "win32") return "powershell.exe";
  const systemRoot = String(env.SystemRoot || env.windir || "C:\\Windows");
  return path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function psQuote(value) {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

/** PowerShell: остановить сервер на 8100/8080, трей и clo run этого корня. */
export function windowsStopScript(root) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$root = ${psQuote(root)}`,
    "$ports = 8100, 8080",
    "$procIds = @()",
    "foreach ($port in $ports) {",
    "  $procIds += (Get-NetTCPConnection -State Listen -LocalPort $port | Select-Object -ExpandProperty OwningProcess)",
    "}",
    "$procIds = $procIds | Where-Object { $_ -and $_ -ne $PID } | Sort-Object -Unique",
    "foreach ($procId in $procIds) { Stop-Process -Id $procId -Force }",
    "Get-CimInstance Win32_Process | Where-Object {",
    "  $_.CommandLine -and $_.CommandLine.Contains($root) -and ($_.CommandLine -match 'tray\\.ps1' -or $_.CommandLine -match 'clo(\\.exe)?\\s+run')",
    "} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }",
    "Write-Output 'stopped'"
  ].join("; ");
}

/** PowerShell: поднять трей-супервизор (он держит сервер и туннели). */
export function windowsStartScript({ root, trayPath, powershell = "powershell.exe" }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$root = ${psQuote(root)}`,
    `$tray = ${psQuote(trayPath)}`,
    // Исключаем сам этот PowerShell: его командная строка тоже содержит путь к tray.ps1.
    "$running = Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.Name -eq 'powershell.exe' -and $_.CommandLine -and $_.CommandLine.Contains($tray) }",
    "if (-not $running) {",
    "  if (Test-Path -LiteralPath $tray) {",
    `    Start-Process -FilePath ${psQuote(powershell)} -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',$tray) -WorkingDirectory $root -WindowStyle Hidden`,
    "  } else {",
    "    Start-Process -FilePath 'node' -ArgumentList @('src/index.js') -WorkingDirectory $root -WindowStyle Hidden",
    "  }",
    "}",
    "Write-Output 'started'"
  ].join("; ");
}

/** Остановить текущие процессы CFMod (best effort, без чужих сервисов). */
export async function stopLocalServices({ target, runner, root, env = process.env, log = () => {} }) {
  if (target.os === "win32") {
    await runner.run({
      command: powershellPath(env, target.os),
      args: [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
        windowsStopScript(root)
      ],
      label: "остановка сервера и туннелей CFMod"
    });
    log("Остановлены текущие сервер и туннели CFMod.");
    return;
  }

  // На Unix сначала штатно останавливаем пользовательские юниты, затем
  // добиваем слушателей наших портов, если они запущены вручную.
  try {
    await runner.run({
      command: "systemctl",
      args: ["--user", "stop", "cfmod.service", "cfmod-tunnel.service"],
      label: "systemctl --user stop CFMod"
    });
  } catch (_) {
    /* systemd может быть недоступен */
  }
  try {
    await runner.run({
      command: "sh",
      args: ["-c", "for p in 8100 8080; do lsof -ti tcp:$p 2>/dev/null | xargs -r kill 2>/dev/null; done; pkill -f 'clo run' 2>/dev/null; true"],
      label: "остановка слушателей 8100/8080"
    });
  } catch (_) {
    /* lsof/pkill могут отсутствовать */
  }
  log("Остановлены текущие сервер и туннели CFMod.");
}

/** Запустить сервер и туннели заново. */
export async function startLocalServices({
  target,
  runner,
  root,
  nodePath = process.execPath,
  cloPath = "",
  env = process.env,
  log = () => {}
}) {
  if (target.os === "win32") {
    const trayPath = path.join(root, TRAY_SCRIPT);
    const powershell = powershellPath(env, target.os);
    await runner.run({
      command: powershell,
      args: [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
        windowsStartScript({ root, trayPath, powershell })
      ],
      label: "запуск сервера и туннелей CFMod"
    });
    log("Запущен CFMod: сервер и туннели.");
    return { started: true };
  }

  try {
    await runner.run({
      command: "systemctl",
      args: ["--user", "restart", "cfmod.service", "cfmod-tunnel.service"],
      label: "systemctl --user restart CFMod"
    });
    log("Запущены systemd-юниты CFMod: сервер и туннели.");
    return { started: true };
  } catch (_) {
    // Без systemd поднимаем процессы в фоне.
    const server = `nohup ${JSON.stringify(nodePath)} ${JSON.stringify(path.join(root, "src", "index.js"))} >>${JSON.stringify(path.join(root, "cfmod.log"))} 2>&1 &`;
    await runner.run({ command: "sh", args: ["-c", server], cwd: root, label: "запуск сервера CFMod" });
    if (cloPath) {
      const tunnel = `nohup ${JSON.stringify(cloPath)} run >>${JSON.stringify(path.join(root, "cfmod-tunnel.log"))} 2>&1 &`;
      await runner.run({ command: "sh", args: ["-c", tunnel], cwd: root, label: "запуск туннелей CloudPub" });
    }
    log("Запущены сервер и туннели CFMod в фоне.");
    return { started: true };
  }
}

/**
 * Резерв: поднять только сервер напрямую, без трея и туннелей.
 * Нужен, если трей не стартовал (например, нет GUI/окружения).
 */
export async function startServerDirect({
  target,
  runner,
  root,
  nodePath = process.execPath,
  env = process.env,
  log = () => {}
}) {
  const serverScript = path.join(root, "src", "index.js");
  if (target.os === "win32") {
    const powershell = powershellPath(env, target.os);
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `Start-Process -FilePath ${psQuote(nodePath)} -ArgumentList @(${psQuote(serverScript)}) -WorkingDirectory ${psQuote(root)} -WindowStyle Hidden`,
      "Write-Output 'started'"
    ].join("; ");
    await runner.run({
      command: powershell,
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      label: "прямой запуск сервера CFMod"
    });
  } else {
    const command = `nohup ${JSON.stringify(nodePath)} ${JSON.stringify(serverScript)} >>${JSON.stringify(path.join(root, "cfmod.log"))} 2>&1 &`;
    await runner.run({ command: "sh", args: ["-c", command], cwd: root, label: "прямой запуск сервера CFMod" });
  }
  log("Сервер запущен напрямую (без трея и туннелей).");
  return { started: true };
}

/** Дождаться, пока API и веб-хост ответят, или вернуть последнюю пробу. */
export async function waitForLocalServices({
  transport,
  timeoutMs = DEFAULT_WAIT_MS,
  pollMs = POLL_MS,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
} = {}) {
  const deadline = now() + timeoutMs;
  let probe = await probeLocal({ fetchImpl: (url, options) => transport.get(url, options) });
  while ((!probe.apiOk || !probe.webOk) && now() < deadline) {
    await sleep(pollMs);
    probe = await probeLocal({ fetchImpl: (url, options) => transport.get(url, options) });
  }
  return probe;
}
