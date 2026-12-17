// Модуль поставщиков.
//
// Регистрирует единый реестр парсеров в ядре. Состав модулей задаёт
// ./manifest.js, проверку контракта и изоляцию ошибок — ./loader.js.
// Ни один парсер не знает о chrome.*, сообщениях UI или ядре.

import { defineModule } from "../../core/contract.js";
import { PARSERS, parserLoadErrors, parserRegistry } from "./index.js";
import { PARSER_API_VERSION } from "./loader.js";

export default defineModule({
  id: "suppliers",
  version: "2.0.1",
  label: "Парсеры поставщиков",
  dependsOn: ["core"],
  async setup(ctx) {
    const core = ctx.require("core");
    ctx.storage.memory.set("keys", parserRegistry.keys());
    return {
      coreVersion: core.version,
      apiVersion: PARSER_API_VERSION,
      parsers: PARSERS,
      keys: parserRegistry.keys(),
      loadErrors: parserLoadErrors,
      get: (key) => parserRegistry.get(key),
      has: (key) => parserRegistry.has(key),
      list: () => parserRegistry.list()
    };
  }
});
