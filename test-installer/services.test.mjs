import assert from "node:assert/strict";
import { test } from "node:test";
import {
  powershellPath,
  startLocalServices,
  stopLocalServices,
  waitForLocalServices,
  windowsStartScript,
  windowsStopScript
} from "../installer/lib/services.js";

function fakeRunner() {
  const calls = [];
  return {
    calls,
    async run(call) {
      calls.push(call);
      return { code: 0, stdout: "", stderr: "" };
    }
  };
}

test("Windows: остановка только наших портов, трея и clo run этого корня", () => {
  const script = windowsStopScript("C:\\cfmod");
  assert.match(script, /8100, 8080/);
  assert.match(script, /Get-NetTCPConnection/);
  assert.match(script, /tray\\\.ps1/);
  assert.match(script, /clo\(\\\.exe\)\?\\s\+run/);
  // Чужие порты других продуктов не трогаем.
  assert.doesNotMatch(script, /8000|8200|8300/);
  // Кириллица не попадает в -Command строку.
  assert.doesNotMatch(script, /[А-Яа-яЁё]/);
});

test("Windows: запуск трей-супервизора не создаёт второй экземпляр", () => {
  const script = windowsStartScript({ root: "C:\\cfmod", trayPath: "C:\\cfmod\\tray.ps1" });
  assert.match(script, /Get-CimInstance Win32_Process/);
  // Сам PowerShell-лаунчер не должен считаться уже запущенным треем.
  assert.match(script, /\$_\.ProcessId -ne \$PID/);
  assert.match(script, /if \(-not \$running\)/);
  assert.match(script, /-WindowStyle Hidden/);
  assert.match(script, /src\/index\.js/);
});

test("Windows: powershell берётся по SystemRoot, а не из PATH", () => {
  assert.equal(
    powershellPath({ SystemRoot: "D:\\Win" }, "win32"),
    "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
  );
  assert.equal(powershellPath({}, "linux"), "powershell.exe");
});

test("Windows: stop и start идут через powershell с абсолютным корнем", async () => {
  const runner = fakeRunner();
  const env = { SystemRoot: "C:\\Windows" };
  await stopLocalServices({ target: { os: "win32" }, runner, root: "C:\\cfmod", env });
  await startLocalServices({ target: { os: "win32" }, runner, root: "C:\\cfmod", env });
  assert.equal(runner.calls.length, 2);
  assert.equal(runner.calls[0].command, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.match(runner.calls[0].args.join(" "), /'C:\\cfmod'/);
});

test("Unix: stop гасит только пользовательские юниты и наши порты", async () => {
  const runner = fakeRunner();
  await stopLocalServices({ target: { os: "linux" }, runner, root: "/opt/cfmod" });
  const commands = runner.calls.map((call) => `${call.command} ${call.args.join(" ")}`).join("\n");
  assert.match(commands, /systemctl --user stop cfmod\.service cfmod-tunnel\.service/);
  assert.match(commands, /tcp:\$p/);
  assert.doesNotMatch(commands, /8000|8200|8300/);
});

test("waitForLocalServices ждёт готовности до таймаута", async () => {
  let calls = 0;
  const transport = {
    async get(url) {
      calls += 1;
      const isWeb = String(url).includes("manifest");
      // Первые два опроса не готовы, дальше оба сервиса отвечают.
      const ready = calls > 2;
      const ok = ready || !isWeb;
      return { ok, status: ok ? 200 : 503 };
    }
  };
  let clock = 0;
  const probe = await waitForLocalServices({
    transport,
    timeoutMs: 5000,
    pollMs: 100,
    now: () => clock,
    sleep: async (ms) => { clock += ms; }
  });
  assert.equal(probe.apiOk, true);
  assert.equal(probe.webOk, true);
  assert.ok(clock >= 100);
});
