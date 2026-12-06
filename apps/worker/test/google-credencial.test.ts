/**
 * Credencial do Google (Fase 8c, ADR 0039): a colada na tela vale mais que a do ambiente; sem
 * linha (ou com segredo que não decifra) vale o ambiente; o worker guarda 60 s.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptPii } from "@vendzen/core/pii";
import { clearGoogleCredentialsCache, closeDb } from "@vendzen/db";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { googleClient, integrationSecretKeys } from "../src/integrations";

const db = () => getTestDb();
const saved = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET };
const TELA = "1234567890-tela.apps.googleusercontent.com";

async function saveRow(clientId: string, secretEnc: string) {
  await db().deleteFrom("platform_integrations").execute();
  await db().insertInto("platform_integrations").values({ provider: "google", client_id: clientId, client_secret_enc: secretEnc, secret_last4: "abcd" }).execute();
}

beforeEach(async () => {
  await db().deleteFrom("platform_integrations").execute();
  process.env.GOOGLE_CLIENT_ID = "cid-ambiente";
  process.env.GOOGLE_CLIENT_SECRET = "csecret-ambiente";
  clearGoogleCredentialsCache();
});

afterEach(() => {
  clearGoogleCredentialsCache();
});

afterAll(async () => {
  await db().deleteFrom("platform_integrations").execute();
  process.env.GOOGLE_CLIENT_ID = saved.id;
  process.env.GOOGLE_CLIENT_SECRET = saved.secret;
  await closeTestDb();
  await closeDb();
});

describe("googleClient (worker)", () => {
  it("sem linha na tela usa o ambiente; sem nenhum dos dois, não há Google", async () => {
    expect((await googleClient())?.clientId).toBe("cid-ambiente");
    clearGoogleCredentialsCache();
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    expect(await googleClient()).toBeNull();
  });

  it("a credencial da tela vale mais e a troca chega depois do cache", async () => {
    await saveRow(TELA, encryptPii(integrationSecretKeys(), "GOCSPX-tela-segredo"));
    expect((await googleClient())?.clientId).toBe(TELA);

    // Trocou na tela: dentro dos 60 s o worker ainda usa a anterior.
    await saveRow("999-outra.apps.googleusercontent.com", encryptPii(integrationSecretKeys(), "GOCSPX-outro"));
    expect((await googleClient())?.clientId).toBe(TELA);
    clearGoogleCredentialsCache();
    expect((await googleClient())?.clientId).toBe("999-outra.apps.googleusercontent.com");
  });

  it("segredo que não decifra (chave trocada) cai no ambiente", async () => {
    await saveRow(TELA, "v1.nao.decifra.isto");
    expect((await googleClient())?.clientId).toBe("cid-ambiente");
  });
});
