import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrompter } from "../installer/lib/prompt.js";

test("createPrompter: без TTY берутся значения по умолчанию", async () => {
  const prompter = createPrompter({ assumeYes: true });
  assert.equal(prompter.interactive, false);
  assert.equal(await prompter.ask("Путь", { defaultValue: "C:\\x" }), "C:\\x");
  assert.equal(await prompter.confirm("Продолжить?"), true);
  assert.equal(await prompter.confirm("Удалить?", { defaultValue: false }), false);
});

test("createPrompter: валидация значения по умолчанию", async () => {
  const prompter = createPrompter({ assumeYes: true });
  await assert.rejects(
    () => prompter.ask("Путь", { defaultValue: "", validate: (v) => (v ? true : "Путь не указан") }),
    /Путь не указан/
  );
});
