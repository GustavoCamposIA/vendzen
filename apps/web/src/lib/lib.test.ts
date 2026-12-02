import { describe, expect, it } from "vitest";
import { safeNext } from "./action-state";
import { scrub } from "./logger";

describe("safeNext (proteção contra open redirect)", () => {
  it("aceita caminhos internos", () => {
    expect(safeNext("/configuracoes/equipe")).toBe("/configuracoes/equipe");
    expect(safeNext("/convite/abc?x=1")).toBe("/convite/abc?x=1");
  });

  it("rejeita URLs externas e protocol-relative", () => {
    expect(safeNext("https://evil.test")).toBe("/inicio");
    expect(safeNext("//evil.test")).toBe("/inicio");
    expect(safeNext("/\\evil.test")).toBe("/inicio");
    expect(safeNext(null, "/x")).toBe("/x");
  });
});

describe("scrub (PII fora de logs)", () => {
  it("remove CPF, e-mail, telefone e API token", () => {
    const out = scrub(
      "cpf 123.456.789-09 email ana@clinica.com.br fone +55 11 91234-5678 token tok_Abcdefgh_xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    );
    expect(out).not.toMatch(/123\.456/);
    expect(out).not.toMatch(/ana@/);
    expect(out).not.toMatch(/91234/);
    expect(out).not.toMatch(/tok_Abcdefgh/);
    expect(out).toContain("[cpf]");
    expect(out).toContain("[email]");
    expect(out).toContain("[api-token]");
  });
});
