// ESLint для расширения: только структура и явные ошибки, без споров о стиле.
// Смысл — не дать снова появиться дублям объявлений (например,
// `openOrderTask` в content/orders.js) и переменным «из ниоткуда».
// Запуск: npm run check (корень) или npm run lint (extension/).
import globals from "globals";

const browserGlobals = {
  ...globals.browser,
  ...(globals.webextensions || {}),
  ...globals.node
};

export default [
  {
    ignores: [
      "node_modules/**",
      "content/generated/**",
      "icons/**",
      "docs/**",
      "*.crx"
    ]
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: browserGlobals
    },
    rules: {
      // Дубли объявлений в одной области — реальный баг-класс.
      "no-redeclare": "error",
      "no-dupe-keys": "error",
      "no-dupe-args": "error",
      "no-dupe-class-members": "error",
      "no-unreachable": "error",
      "no-const-assign": "error",
      "no-self-assign": "error",
      "no-self-compare": "error",
      "no-unsafe-negation": "error",
      "no-unsafe-optional-chaining": "error",
      "no-unused-vars": [
        "error",
        {
          // `catch (_) { /* комментарий */ }` — осознанный приём проекта.
          args: "none",
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrors: "none",
          ignoreRestSiblings: true
        }
      ],
      "no-undef": "error"
    }
  },
  {
    // Тесты намеренно деструктурируют объекты-песочницы целиком: часть имён
    // нужна только чтобы модуль загрузился, поэтому unused-vars здесь отключён.
    files: ["tests/**/*.mjs"],
    rules: {
      "no-unused-vars": "off"
    }
  }
];
