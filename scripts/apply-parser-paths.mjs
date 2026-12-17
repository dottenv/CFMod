import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = "extension";
const files = [
  "docs/ARCHITECTURE.md",
  "docs/EXTENDING.md",
  "docs/PARSER_CONTRACT.md",
  "tests/availability.test.mjs",
  "tests/cart-add.test.mjs",
  "tests/mlservice-search.test.mjs",
  "tests/parser-contract.test.mjs",
  "tests/partsdirect-cart.test.mjs",
  "tests/supplier-catalog-cache.test.mjs",
  "tests/supplier-catalog.test.mjs",
  "background.js",
  "offscreen.js",
  "README.md"
];

function rewrite(file, replacers) {
  const full = join(root, file);
  let text = readFileSync(full, "utf8");
  for (const [pattern, value] of replacers) text = text.replace(pattern, value);
  writeFileSync(full, text, "utf8");
}

for (const file of files) {
  rewrite(file, [
    [/shared\/parsers\//g, "modules/suppliers/"],
    [/modules\/suppliers\/(moba|liberti|partsdirect|mlservice)\.js/g, "modules/suppliers/parsers/$1.js"]
  ]);
}

for (const name of ["moba", "liberti", "partsdirect", "mlservice"]) {
  rewrite(`modules/suppliers/parsers/${name}.js`, [
    [/from "\.\/helpers\.js"/g, 'from "../helpers.js"'],
    [/from "\.\/contracts\.js"/g, 'from "../contracts.js"']
  ]);
}
