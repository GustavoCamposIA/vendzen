import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Logger central (src/lib/logger.ts), nunca console.
      "no-console": "error",
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "@vendzen/db/testing", message: "Utilitários de teste não entram no app." },
            { name: "pg", message: "Acesse o banco só por withUser/withOrg/withService (@vendzen/db)." },
            { name: "kysely", importNames: ["Kysely"], message: "Não crie conexões no app; use @vendzen/db." },
          ],
        },
      ],
    },
  },
  {
    // E2E prepara dados de teste direto no banco local (ex.: segredo do webhook conhecido).
    files: ["e2e/**"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    files: ["src/components/ui/**"],
    rules: { "no-console": "off" },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "playwright-report/**", "test-results/**"]),
]);

export default eslintConfig;
