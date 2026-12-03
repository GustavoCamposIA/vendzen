/**
 * Concede (ou revoga com --revoke) o papel de platform admin a um usuário existente.
 * Uso: pnpm admin:grant fulano@empresa.com [--revoke]
 * Platform admins nunca são concedidos pela UI pública (docs/adr/0006).
 */
import { closeDb, sql, withService } from "../src/index";

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  const revoke = process.argv.includes("--revoke");
  if (!email || !email.includes("@")) {
    console.error("Uso: pnpm admin:grant <email> [--revoke]");
    process.exit(1);
  }

  const result = await withService("cli:admin-grant", async (trx) => {
    // profiles espelha auth.users (trigger); o service_role não tem grant em auth.users.
    const user = await trx
      .selectFrom("profiles")
      .select(["id"])
      .where(sql<string>`lower(email)`, "=", email)
      .executeTakeFirst();
    if (!user) return "not_found" as const;
    if (revoke) {
      await trx.deleteFrom("platform_admins").where("user_id", "=", user.id).execute();
      return "revoked" as const;
    }
    await trx
      .insertInto("platform_admins")
      .values({ user_id: user.id })
      .onConflict((oc) => oc.column("user_id").doNothing())
      .execute();
    return "granted" as const;
  });

  const messages = {
    not_found: `Nenhum usuário com o e-mail ${email}. Ele precisa criar a conta antes.`,
    granted: `${email} agora é platform admin.`,
    revoked: `${email} deixou de ser platform admin.`,
  };
  console.log(messages[result]);
  await closeDb();
  if (result === "not_found") process.exit(1);
}

main().catch(async (e) => {
  console.error(e);
  await closeDb();
  process.exit(1);
});
