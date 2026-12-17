import path from "node:path";
import { createInterface } from "node:readline/promises";

const YES = new Set(["y", "yes", "д", "да", "1"]);
const NO = new Set(["n", "no", "н", "нет", "0"]);

/**
 * Интерактивный ввод. В неинтерактивном режиме (--yes / без TTY)
 * используются значения по умолчанию.
 */
export function createPrompter({ input = process.stdin, output = process.stdout, env = process.env, assumeYes = false } = {}) {
  const interactive = !assumeYes && Boolean(input.isTTY && output.isTTY);
  let rl = null;

  function ensureInterface() {
    if (!interactive) return null;
    if (!rl) rl = createInterface({ input, output, terminal: true });
    return rl;
  }

  async function ask(message, { defaultValue = "", validate } = {}) {
    if (!interactive) {
      const value = String(defaultValue ?? "");
      if (validate) {
        const result = validate(value);
        if (result !== true) throw new Error(result);
      }
      return value;
    }
    const suffix = defaultValue ? ` [${defaultValue}]` : "";
    const answer = (await ensureInterface().question(`${message}${suffix}: `)).trim();
    const value = answer || String(defaultValue ?? "");
    if (validate) {
      const result = validate(value);
      if (result !== true) {
        output.write(`  ${result}\n`);
        return ask(message, { defaultValue, validate });
      }
    }
    return value;
  }

  async function confirm(message, { defaultValue = true } = {}) {
    if (!interactive) return Boolean(defaultValue);
    const hint = defaultValue ? "Y/n" : "y/N";
    const answer = (await ensureInterface().question(`${message} [${hint}]: `)).trim().toLowerCase();
    if (!answer) return Boolean(defaultValue);
    if (YES.has(answer)) return true;
    if (NO.has(answer)) return false;
    output.write("  Введите y или n.\n");
    return confirm(message, { defaultValue });
  }

  function close() {
    if (rl) {
      rl.close();
      rl = null;
    }
  }

  return { interactive, ask, confirm, close };
}

/**
 * Путь распаковки спрашивается при каждой обычной установке.
 * envValue (--extension-dir или CFMOD_EXTENSION_DIR) пропускает вопрос;
 * current служит значением по умолчанию, а не молчаливым выбором.
 */
export async function requestExtensionDir({ current = "", envValue = "", prompter, fallback = "" }) {
  if (envValue !== undefined && envValue !== null && String(envValue).trim()) {
    return path.resolve(String(envValue).trim());
  }
  const hint = String(current ?? "").trim() || String(fallback ?? "").trim();
  const answer = await prompter.ask(
    hint
      ? `Путь, куда распаковать расширение CFMod (прежний путь: ${hint})`
      : "Путь, куда распаковать расширение CFMod",
    {
      defaultValue: hint,
      validate: (value) => String(value ?? "").trim() ? true : "Путь к расширению CFMod не указан"
    }
  );
  if (!String(answer ?? "").trim()) throw new Error("Путь к расширению CFMod не указан");
  return path.resolve(String(answer).trim());
}

export function validateAclEmail(value) {
  const email = String(value ?? "").trim();
  if (!email) return "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Укажите корректный email для ACL веб-клиента");
  }
  return email;
}

/** Email необязателен: CloudPub ACL отключён, поле остаётся для совместимости. */
export async function resolveAclEmail({ current = "", envValue = "", prompter }) {
  const preset = String(envValue ?? "").trim() || String(current ?? "").trim();
  if (preset) return validateAclEmail(preset);
  if (!prompter?.interactive) return "";
  const answer = await prompter.ask("Email владельца (необязательно, ACL отключён)", { defaultValue: current });
  return validateAclEmail(answer);
}
