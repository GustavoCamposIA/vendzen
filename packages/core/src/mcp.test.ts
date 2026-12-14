import { describe, expect, it } from "vitest";
import { MCP_PROTOCOL_VERSIONS, MCP_TOOLS, mcpToolListing, mcpToolResult, mcpToolsFor, negotiateMcpVersion, parseJsonRpc } from "./mcp";
import { PERMISSIONS } from "./rbac";

describe("MCP: protocolo", () => {
  it("negocia a versão: a pedida se conhecida, senão a mais nova", () => {
    expect(negotiateMcpVersion("2025-06-18")).toBe("2025-06-18");
    expect(negotiateMcpVersion("1999-01-01")).toBe(MCP_PROTOCOL_VERSIONS[0]);
    expect(negotiateMcpVersion(undefined)).toBe(MCP_PROTOCOL_VERSIONS[0]);
  });

  it("confere o JSON-RPC: recusa lote, versão errada e params que não são objeto", () => {
    expect(parseJsonRpc([{ jsonrpc: "2.0", id: 1, method: "ping" }])).toMatchObject({ ok: false, code: -32600 });
    expect(parseJsonRpc({ jsonrpc: "1.0", id: 1, method: "ping" })).toMatchObject({ ok: false, code: -32600, id: 1 });
    expect(parseJsonRpc({ jsonrpc: "2.0", id: "a", method: "x", params: [1] })).toMatchObject({ ok: false, code: -32602, id: "a" });
    expect(parseJsonRpc({ jsonrpc: "2.0", method: "notifications/initialized" })).toEqual({
      ok: true,
      msg: { jsonrpc: "2.0", method: "notifications/initialized" },
    });
    expect(parseJsonRpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "x" } })).toMatchObject({ ok: true, msg: { id: 7 } });
  });
});

describe("MCP: ferramentas", () => {
  it("nomes únicos em snake_case, permissões que existem e schema fechado", () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of MCP_TOOLS) {
      expect(t.name).toMatch(/^[a-z][a-z_]{2,63}$/);
      expect(t.permission in PERMISSIONS).toBe(true);
      expect(t.inputSchema.additionalProperties).toBe(false);
      for (const r of (t.inputSchema as { required?: string[] }).required ?? []) expect(Object.keys(t.inputSchema.properties)).toContain(r);
    }
  });

  it("o papel decide a lista: leitor só consulta, atendente envia, ninguém vê o que não pode", () => {
    const viewer = mcpToolsFor("viewer").map((t) => t.name);
    expect(viewer).toContain("buscar_contatos");
    expect(viewer).not.toContain("enviar_mensagem");
    expect(viewer).not.toContain("criar_lead");
    expect(mcpToolsFor("viewer").every((t) => t.readOnly)).toBe(true);
    expect(mcpToolsFor("agent").map((t) => t.name)).toContain("enviar_mensagem");
    expect(mcpToolsFor("admin")).toHaveLength(MCP_TOOLS.length);
  });

  it("listagem com anotações e resultado com texto + objeto", () => {
    const l = mcpToolListing(MCP_TOOLS.find((t) => t.name === "enviar_mensagem")!);
    expect(l.annotations).toMatchObject({ readOnlyHint: false, openWorldHint: true });
    const r = mcpToolResult([1, 2]);
    expect(r.structuredContent).toEqual({ resultado: [1, 2] });
    expect(JSON.parse(r.content[0]!.text)).toEqual({ resultado: [1, 2] });
    expect(r.isError).toBe(false);
  });
});
