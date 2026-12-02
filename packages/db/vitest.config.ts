import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Testes de banco compartilham o mesmo Postgres: rodar em sequência.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
