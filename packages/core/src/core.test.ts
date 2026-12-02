import { describe, expect, it } from "vitest";
import {
  AppError,
  assignableRoles,
  can,
  createApiTokenSchema,
  fail,
  formatMoney,
  fromPgError,
  generateApiToken,
  generateRecoveryCodes,
  looksLikeApiToken,
  minRole,
  ok,
  parseMoneyToCents,
  passwordSchema,
  roleAtLeast,
  sha256Hex,
  toSnake,
} from "./index";

describe("RBAC", () => {
  it("respeita a hierarquia viewer < agent < manager < admin", () => {
    expect(roleAtLeast("admin", "manager")).toBe(true);
    expect(roleAtLeast("agent", "manager")).toBe(false);
    expect(roleAtLeast(null, "viewer")).toBe(false);
  });

  it("aplica permissões nomeadas", () => {
    expect(can("manager", "invitations.create")).toBe(true);
    expect(can("agent", "invitations.create")).toBe(false);
    expect(can("manager", "api_tokens.manage")).toBe(false);
    expect(can("admin", "api_tokens.manage")).toBe(true);
    expect(can("viewer", "audit.read")).toBe(false);
  });

  it("limita papéis atribuíveis ao papel de quem convida", () => {
    expect(assignableRoles("manager")).toEqual(["viewer", "agent", "manager"]);
    expect(minRole("admin", "agent")).toBe("agent");
  });
});

describe("envelope da API", () => {
  it("monta ok/fail", () => {
    expect(ok({ a: 1 })).toEqual({ ok: true, data: { a: 1 } });
    expect(fail("forbidden", "x", undefined, "req_1")).toEqual({
      ok: false,
      error: { code: "forbidden", message: "x", request_id: "req_1" },
    });
  });

  it("converte para snake_case e datas para ISO", () => {
    expect(toSnake({ createdAt: new Date("2026-01-02T03:04:05Z"), maxRole: "agent" })).toEqual({
      created_at: "2026-01-02T03:04:05.000Z",
      max_role: "agent",
    });
  });
});

describe("erros do Postgres", () => {
  it("traduz hints das nossas funções", () => {
    const e = fromPgError({ code: "P0001", hint: "last_admin" });
    expect(e).toBeInstanceOf(AppError);
    expect(e?.code).toBe("conflict");
  });

  it("traduz unique violation", () => {
    expect(fromPgError({ code: "23505" })?.status).toBe(409);
    expect(fromPgError({ code: "99999" })).toBeNull();
  });
});

describe("tokens", () => {
  it("gera API token no formato tok_ e guarda só o hash", () => {
    const t = generateApiToken();
    expect(looksLikeApiToken(t.token)).toBe(true);
    expect(t.token.startsWith(`${t.prefix}_`)).toBe(true);
    expect(t.hash).toBe(sha256Hex(t.token));
    expect(looksLikeApiToken("tok_curto")).toBe(false);
  });

  it("gera códigos de recuperação únicos", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
  });
});

describe("dinheiro", () => {
  it("formata e interpreta centavos", () => {
    expect(formatMoney({ amountCents: 123456, currency: "BRL" })).toMatch(/1\.234,56/);
    expect(parseMoneyToCents("1.234,56")).toBe(123456);
    expect(parseMoneyToCents("1234.5")).toBe(123450);
    expect(parseMoneyToCents("abc")).toBeNull();
    expect(() => formatMoney({ amountCents: 1.5, currency: "BRL" })).toThrow();
  });
});

describe("schemas", () => {
  it("exige senha forte", () => {
    expect(passwordSchema.safeParse("fraca").success).toBe(false);
    expect(passwordSchema.safeParse("Leadify-dev-123").success).toBe(true);
  });

  it("aplica defaults do token", () => {
    expect(createApiTokenSchema.parse({ name: "n8n" })).toEqual({
      name: "n8n",
      max_role: "agent",
      expires_in_days: 365,
      daily_request_limit: null,
    });
  });
});
