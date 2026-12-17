const COLORS = {
  reset: "\u001b[0m",
  bold: "\u001b[1m",
  dim: "\u001b[2m",
  cyan: "\u001b[36m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  red: "\u001b[31m",
  gray: "\u001b[90m"
};

/** Небольшой слой вывода: цвета только в TTY, обычный текст в файлах и тестах. */
export function createUi({ stdout = process.stdout, stderr = process.stderr, color = Boolean(stdout.isTTY) } = {}) {
  const paint = (name, text) => color ? `${COLORS[name]}${text}${COLORS.reset}` : String(text);
  const write = (line) => stdout.write(`${line}\n`);
  const writeErr = (line) => stderr.write(`${line}\n`);

  return {
    color,
    banner() {
      write("");
      write(paint("cyan", "  CFMod"));
      write(paint("gray", "  установка локального сервера, расширения и туннелей"));
      write("");
    },
    step(number, total, title) {
      write("");
      write(`${paint("cyan", `[${number}/${total}]`)} ${paint("bold", title)}`);
    },
    ok(text) { write(`${paint("green", "  ✓")} ${text}`); },
    warn(text) { write(`${paint("yellow", "  !")} ${text}`); },
    error(text) { writeErr(`${paint("red", "  ✗")} ${text}`); },
    info(text) { write(`  ${text}`); },
    detail(text) { write(paint("gray", `  ${text}`)); },
    debug(text) {
      if (process.env.CFMOD_VERBOSE === "1") write(paint("gray", `  ${text}`));
    },
    blank() { write(""); },
    summary(lines) {
      write("");
      write(paint("green", paint("bold", "  Готово.")));
      for (const line of lines) write(`  ${line}`);
      write("");
    }
  };
}
