// Манифест автозагрузки модулей CFMod.
//
// Единственное место, где перечислены системные модули. Порядок в массиве не
// важен: ядро само строит очередь по dependsOn. Новый модуль добавляется одной
// строкой, без правок background.js и соседних модулей.

import core from "./core/index.js";
import crmfix from "./crmfix/index.js";
import ui from "./ui/index.js";
import suppliers from "./suppliers/module.js";

export const AUTOLOAD_MODULES = Object.freeze([
  core,
  crmfix,
  ui,
  suppliers
]);
