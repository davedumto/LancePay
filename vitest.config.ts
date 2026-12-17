import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: false,
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: [
            "tests/**/*.test.ts",
            "app/**/__tests__/**/*.test.ts",
            "app/**/tests/**/*.test.ts",
            "app/**/*.test.ts",
            "lib/**/*.test.ts",
          ],
          exclude: ["tests/integration/**"],
        },
      },
      {
        extends: true,
        test: {
          name: "jsdom",
          environment: "jsdom",
          setupFiles: ["tests/setup.dom.ts"],
          include: [
            "tests/**/*.test.tsx",
            "app/**/*.test.tsx",
            "components/**/*.test.tsx",
            "hooks/**/*.test.tsx",
            "lib/**/*.test.tsx",
          ],
        },
      },
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
