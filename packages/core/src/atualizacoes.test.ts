import { describe, expect, it } from "vitest";
import { readUpdateChanges, shortSha, updateStatus, updateStepIndex } from "./atualizacoes";

const NOW = new Date("2026-12-10T12:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
const A = "a".repeat(40);
const B = "b".repeat(40);

describe("updateStatus (Fase 9)", () => {
  it("vigia vivo e versão nova: pode verificar e atualizar", () => {
    const s = updateStatus({ current_sha: A, latest_sha: B, checked_at: ago(5), vigia_seen_at: ago(1) }, null, NOW);
    expect(s).toMatchObject({ vigia: "ok", hasUpdate: true, canCheck: true, canUpdate: true, updateBlocked: null });
  });

  it("já na mais nova: verifica, mas não atualiza", () => {
    const s = updateStatus({ current_sha: A, latest_sha: A, checked_at: ago(5), vigia_seen_at: ago(0) }, null, NOW);
    expect(s).toMatchObject({ hasUpdate: false, canCheck: true, canUpdate: false, updateBlocked: "Já está na versão mais nova." });
  });

  it("vigia sem sinal ou nunca instalado desliga os dois botões", () => {
    const silent = updateStatus({ current_sha: A, latest_sha: B, checked_at: null, vigia_seen_at: ago(12) }, null, NOW);
    expect(silent).toMatchObject({ vigia: "sem_sinal", vigiaSilentMinutes: 12, canCheck: false, canUpdate: false });
    expect(silent.updateBlocked).toBe("Sem sinal do vigia há 12 min.");
    const never = updateStatus({ current_sha: null, latest_sha: null, checked_at: null, vigia_seen_at: null }, null, NOW);
    expect(never).toMatchObject({ vigia: "nunca", vigiaSilentMinutes: null, hasUpdate: false, canCheck: false });
  });

  it("pedido aberto segura novos pedidos; pedido encerrado não", () => {
    const state = { current_sha: A, latest_sha: B, checked_at: ago(5), vigia_seen_at: ago(1) };
    expect(updateStatus(state, { kind: "atualizar", status: "rodando" }, NOW).updateBlocked).toBe("Já tem uma atualização em andamento.");
    expect(updateStatus(state, { kind: "verificar", status: "pendente" }, NOW).canCheck).toBe(false);
    expect(updateStatus(state, { kind: "atualizar", status: "ok" }, NOW).canUpdate).toBe(true);
  });
});

describe("dados do vigia", () => {
  it("lista do que mudou ignora lixo", () => {
    expect(
      readUpdateChanges([
        { sha: "ce2088a1", title: "Fase 8b", date: "2026-12-04T22:00:00Z" },
        { sha: "x;rm -rf", title: "mau" },
        { sha: "abcdef0", title: "  " },
        null,
        "texto",
      ]),
    ).toEqual([{ sha: "ce2088a1", title: "Fase 8b", date: "2026-12-04T22:00:00Z" }]);
    expect(readUpdateChanges({})).toEqual([]);
  });

  it("etapas e sha curto", () => {
    expect(updateStepIndex("backup")).toBe(0);
    expect(updateStepIndex("pronto")).toBe(4);
    expect(updateStepIndex(null)).toBe(-1);
    expect(shortSha(A)).toBe("aaaaaaa");
    expect(shortSha(null)).toBe("—");
  });
});
