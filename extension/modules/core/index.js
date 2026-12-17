// Системный модуль ядра.
//
// Не содержит бизнес-логики: отдаёт другим модулям версию контракта,
// собственное пространство хранения и логгер. Зависимостей нет — ядро
// загружается первым.

import { MODULE_API_VERSION, defineModule } from "../../core/contract.js";

export const CORE_VERSION = "2.0.1";

export default defineModule({
  id: "core",
  version: CORE_VERSION,
  label: "Ядро CFMod",
  api: MODULE_API_VERSION,
  dependsOn: [],
  async setup(ctx) {
    return {
      version: CORE_VERSION,
      moduleApi: MODULE_API_VERSION,
      storage: ctx.storage,
      logger: ctx.logger,
      describe: ctx.describe
    };
  }
});
