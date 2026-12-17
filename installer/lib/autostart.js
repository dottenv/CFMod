import path from "node:path";
import os from "node:os";
import { TRAY_SCRIPT } from "./constants.js";
import { isFile } from "./io.js";
import { powershellPath } from "./services.js";

const AUTOSTART_NAME = "CFMod";
const SHORTCUT_FILE = `${AUTOSTART_NAME}.lnk`;
const UNIX_SERVICE = "cfmod.service";
const UNIX_TUNNEL_SERVICE = "cfmod-tunnel.service";
const MAC_LABEL = "com.cfmod.local";
const MAC_TUNNEL_LABEL = "com.cfmod.tunnel";

/** Экранирование строк PowerShell: кавычки удваиваются, shell не используется. */
export function psQuote(value) {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

/** Значение для systemd-юнита: кавычки защищают пробелы, `%` экранируется. */
export function systemdQuote(value) {
  return `"${String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;
}

function xml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Папка автозапуска текущего пользователя Windows — права администратора не нужны. */
export function windowsStartupDir(env = {}) {
  const appData = String(env.APPDATA ?? "").trim();
  if (appData) return path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
  const profile = String(env.USERPROFILE ?? "").trim();
  if (profile) {
    return path.join(profile, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
  }
  return "";
}

/** COM WScript.Shell создаёт/перезаписывает один и тот же ярлык в Startup. */
function startupShortcutScript({ root, trayPath, startupDir, shortcut, powershell = "powershell.exe" }) {
  const startupExpr = startupDir ? psQuote(startupDir) : "[Environment]::GetFolderPath('Startup')";
  const linkExpr = shortcut ? psQuote(shortcut) : `Join-Path $startup ${psQuote(SHORTCUT_FILE)}`;
  const argumentsText = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${trayPath}"`;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$startup = ${startupExpr}`,
    `$link = ${linkExpr}`,
    "if (-not (Test-Path -LiteralPath $startup)) { New-Item -ItemType Directory -Path $startup -Force | Out-Null }",
    "$shell = New-Object -ComObject WScript.Shell",
    "$item = $shell.CreateShortcut($link)",
    `$item.TargetPath = ${psQuote(powershell)}`,
    `$item.Arguments = ${psQuote(argumentsText)}`,
    `$item.WorkingDirectory = ${psQuote(root)}`,
    "$item.WindowStyle = 7",
    `$item.Description = ${psQuote(AUTOSTART_NAME)}`,
    "$item.Save()",
    "Write-Output $link"
  ].join("; ");
}

/**
 * Автозапуск: Windows — ярлык в Startup без админки, Unix — пользовательские
 * unit-файлы. Установщик только создаёт автозапуск и ничего не стартует сейчас.
 */
export async function installAutostart({
  target,
  root,
  cacheDir,
  io,
  runner,
  env,
  nodePath = process.execPath,
  cloPath = "",
  log = () => {}
}) {
  if (target.os === "win32") {
    const trayPath = path.join(root, TRAY_SCRIPT);
    if (!(await isFile(io, trayPath))) {
      throw new Error(`Не найден ${TRAY_SCRIPT} в корне проекта`);
    }
    const startupDir = windowsStartupDir(env);
    const shortcut = startupDir ? path.join(startupDir, SHORTCUT_FILE) : "";
    const powershell = powershellPath(env, target.os);
    await runner.run({
      command: powershell,
      args: [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
        startupShortcutScript({ root, trayPath, startupDir, shortcut, powershell })
      ],
      label: "автозапуск Windows: ярлык в Startup"
    });
    const file = shortcut || SHORTCUT_FILE;
    log(`Автозапуск: ярлык ${file} в Startup, без прав администратора`);
    return { applied: true, file };
  }

  const runnerPath = path.join(root, "src", "index.js");
  const nodeExe = nodePath;
  const home = String(env?.HOME ?? "").trim() || os.homedir();

  if (target.os === "darwin") {
    const agentsDir = path.join(home, "Library", "LaunchAgents");
    const file = path.join(agentsDir, `${MAC_LABEL}.plist`);
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${MAC_LABEL}</string>
<key>ProgramArguments</key><array><string>${xml(nodeExe)}</string><string>${xml(runnerPath)}</string></array>
<key>WorkingDirectory</key><string>${xml(root)}</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>
`;
    await io.mkdir(agentsDir, { recursive: true });
    await io.writeFile(file, content);
    let tunnelFile = "";
    if (cloPath) {
      tunnelFile = path.join(agentsDir, `${MAC_TUNNEL_LABEL}.plist`);
      const tunnel = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${MAC_TUNNEL_LABEL}</string>
<key>ProgramArguments</key><array><string>${xml(cloPath)}</string><string>run</string></array>
<key>WorkingDirectory</key><string>${xml(root)}</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>
`;
      await io.writeFile(tunnelFile, tunnel);
    }
    log(`Автозапуск: launchd ${MAC_LABEL}${tunnelFile ? ` и ${MAC_TUNNEL_LABEL}` : ""}`);
    return { applied: true, file, tunnelFile, startsNow: false };
  }

  const configDir = String(env?.XDG_CONFIG_HOME ?? "").trim()
    ? path.resolve(String(env.XDG_CONFIG_HOME).trim())
    : path.join(home, ".config");
  const userUnitDir = path.join(configDir, "systemd", "user");
  const content = [
    "[Unit]", "Description=CFMod local server", "After=network-online.target", "",
    "[Service]", "Type=simple", `WorkingDirectory=${systemdQuote(root)}`,
    `ExecStart=${systemdQuote(nodeExe)} ${systemdQuote(runnerPath)}`, "Restart=always", "RestartSec=5", "",
    "[Install]", "WantedBy=default.target", ""
  ].join("\n");
  const userFile = path.join(userUnitDir, UNIX_SERVICE);
  const generated = path.join(cacheDir, "autostart", UNIX_SERVICE);
  await io.mkdir(userUnitDir, { recursive: true });
  await io.writeFile(userFile, content);
  await io.mkdir(path.dirname(generated), { recursive: true });
  await io.writeFile(generated, content);

  let tunnelFile = "";
  let tunnelGenerated = "";
  if (cloPath) {
    const tunnelContent = [
      "[Unit]", "Description=CFMod CloudPub tunnels", "After=network-online.target", "",
      "[Service]", "Type=simple", `WorkingDirectory=${systemdQuote(root)}`,
      `ExecStart=${systemdQuote(cloPath)} run`, "Restart=always", "RestartSec=5", "",
      "[Install]", "WantedBy=default.target", ""
    ].join("\n");
    tunnelFile = path.join(userUnitDir, UNIX_TUNNEL_SERVICE);
    tunnelGenerated = path.join(cacheDir, "autostart", UNIX_TUNNEL_SERVICE);
    await io.writeFile(tunnelFile, tunnelContent);
    await io.writeFile(tunnelGenerated, tunnelContent);
  }

  try {
    await runner.run({ command: "systemctl", args: ["--user", "daemon-reload"], label: "systemd --user daemon-reload" });
    const units = [UNIX_SERVICE, ...(tunnelFile ? [UNIX_TUNNEL_SERVICE] : [])];
    await runner.run({ command: "systemctl", args: ["--user", "enable", ...units], label: "systemd --user enable" });
    log(`Автозапуск: systemd --user ${units.join(", ")}`);
    return { applied: true, file: userFile, tunnelFile, startsNow: false };
  } catch (error) {
    log(`[внимание] не удалось включить systemd --user: ${error?.message ?? error}`);
    log(`Инструкция автозапуска: ${generated}${tunnelGenerated ? `, ${tunnelGenerated}` : ""}`);
    return { applied: false, file: generated, tunnelFile: tunnelGenerated, startsNow: false };
  }
}
