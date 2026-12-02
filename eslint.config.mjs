// Lint dos pacotes (packages/*) e do worker. O app Next tem a própria config em apps/web.
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", "apps/web/**", "**/generated.ts"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "no-console": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    // Scripts de linha de comando podem escrever no terminal.
    files: ["packages/*/scripts/**"],
    rules: { "no-console": "off" },
  },
);
