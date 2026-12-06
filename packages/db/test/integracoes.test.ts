/**
 * Fase 8c (ADR 0039): credencial do Google pela tela. Tabela de plataforma: ninguém além do
 * serviço lê ou grava, um registro por provedor, e a auditoria nunca guarda o segredo.
 */
import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, inRollback } from "../src/testing";

describe("platform_integrations", () => {
  it("authenticated não lê nem grava, nem o admin da plataforma pela sessão", async () => {
    await inRollback(async (trx) => {
      for (const who of [{ userId: SEED.platformAdmin }, { userId: SEED.a.admin, orgId: SEED.orgA }]) {
        await actAs(trx, who);
        const read = await attempt(trx, () => sql`select * from public.platform_integrations`.execute(trx));
        expect(read.ok ? "ok" : read.code).toBe("42501");
        const write = await attempt(trx, () =>
          sql`insert into public.platform_integrations (provider, client_id, client_secret_enc) values ('google', '1-a.apps.googleusercontent.com', 'v1.x.y.z')`.execute(trx),
        );
        expect(write.ok ? "ok" : write.code).toBe("42501");
      }
    });
  });

  it("o serviço grava um por provedor e a auditoria esconde o segredo", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const row = await trx
        .insertInto("platform_integrations")
        .values({ provider: "google", client_id: "1234567890-abc.apps.googleusercontent.com", client_secret_enc: "v1.iv.tag.segredo-cifrado", secret_last4: "WXYZ", configured_by: SEED.platformAdmin })
        .returning("id")
        .executeTakeFirstOrThrow();
      const again = await attempt(trx, () =>
        trx.insertInto("platform_integrations").values({ provider: "google", client_id: "999-b.apps.googleusercontent.com", client_secret_enc: "v1.a.b.c" }).execute(),
      );
      expect(again.ok ? "ok" : again.code).toBe("23505");
      const other = await attempt(trx, () =>
        sql`insert into public.platform_integrations (provider, client_id, client_secret_enc) values ('outro', '1-a.apps.googleusercontent.com', 'v1.x.y.z')`.execute(trx),
      );
      expect(other.ok ? "ok" : other.code).toBe("23514");

      // Como o serviço: segredo novo + "testado em" (só o segredo, escondido nos dois lados, não muda o diff).
      await trx.updateTable("platform_integrations").set({ client_secret_enc: "v1.iv.tag.outro-segredo", checked_at: new Date() }).where("id", "=", row.id).execute();
      await trx.deleteFrom("platform_integrations").where("id", "=", row.id).execute();
      const audit = await trx.selectFrom("audit_log").select(["action", "diff"]).where("entity", "=", "platform_integrations").where("entity_id", "=", row.id).execute();
      expect(audit.map((a) => a.action).sort()).toEqual(["delete", "insert", "update"]);
      const text = JSON.stringify(audit.map((a) => a.diff));
      expect(text).not.toContain("segredo-cifrado");
      expect(text).not.toContain("outro-segredo");
      expect(text).toContain("[redacted]");
    });
  });
});
