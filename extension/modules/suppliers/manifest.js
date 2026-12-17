// Манифест автозагрузки парсеров поставщиков.
//
// Единственное место, где перечислены модули. Новый поставщик добавляется
// сюда одной строкой; index.js и остальные слои не меняются.

import moba from "./parsers/moba.js";
import liberti from "./parsers/liberti.js";
import partsdirect from "./parsers/partsdirect.js";
import mlservice from "./parsers/mlservice.js";
import remag from "./parsers/remag.js";

export const PARSER_MODULES = Object.freeze([
  moba,
  liberti,
  partsdirect,
  mlservice,
  remag
]);
