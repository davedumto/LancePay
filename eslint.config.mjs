import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";
import moneyModelsLibOnly from "./eslint-rules/money-models-lib-only.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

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
        },
      },
    },
    rules: {
      "lancepay/money-models-lib-only": "error",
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
