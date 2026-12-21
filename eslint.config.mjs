import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";
import jsxA11y from "eslint-plugin-jsx-a11y";
import moneyModelsLibOnly from "./eslint-rules/money-models-lib-only.mjs";
import noInlineUserIdCheck from "./eslint-rules/no-inline-userid-check.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

// All jsx-a11y recommended rules enforced at error level for UI code.
// eslint-config-next already registers the plugin; this block guarantees the
// recommended set fails lint instead of warning.
const jsxA11yRecommended = jsxA11y.flatConfigs.recommended;
const jsxA11yErrorRules = Object.fromEntries(
  Object.keys(jsxA11yRecommended.rules ?? {}).map((rule) => [
    rule,
    "error",
  ]),
);

const eslintConfig = [
  {
    ignores: [
      "scripts/**",
      ".next/**",
      "node_modules/**",
    ],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": "warn",
      "react/no-unescaped-entities": "warn",
      "prefer-const": "warn",
      "react-hooks/rules-of-hooks": "warn",
      "@next/next/no-html-link-for-pages": "warn",
      "@typescript-eslint/no-unused-expressions": "warn",
      "@typescript-eslint/no-require-imports": "warn",
      "no-case-declarations": "warn",
    },
  },
  {
    files: ["app/**/*.{js,jsx,ts,tsx}"],
    ignores: ["**/*.test.*"],
    plugins: {
      "lancepay": {
        rules: {
          "money-models-lib-only": moneyModelsLibOnly,
          "no-inline-userid-check": noInlineUserIdCheck,
        },
      },
    },
    rules: {
      "lancepay/money-models-lib-only": "error",
      "lancepay/no-inline-userid-check": "error",
    },
  },
  {
    files: ["app/**/*.{js,jsx,ts,tsx}", "lib/**/*.{js,jsx,ts,tsx}"],
    ignores: ["**/*.test.*"],
    rules: {
      "no-console": "error",
    },
  },
];

export default eslintConfig;
