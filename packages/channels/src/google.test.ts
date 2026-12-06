import { describe, expect, it, vi } from "vitest";
import { GoogleCalendarClient, GoogleError, emailFromIdToken, googleAuthUrl } from "./index";

const NOW = new Date("2026-12-10T12:00:00Z");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const idToken = (payload: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.y`;

function client(handler: (url: string, init: RequestInit) => Response) {
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => handler(String(url), init ?? {}));
  return { fetch, google: new GoogleCalendarClient({ clientId: "cid", clientSecret: "csecret", fetch: fetch as unknown as typeof globalThis.fetch }) };
}

describe("OAuth", () => {
  it("URL de consentimento pede acesso offline, consentimento e só os escopos da agenda", () => {
    const u = new URL(googleAuthUrl({ clientId: "cid", redirectUri: "https://app.test/api/agenda/google/callback", state: "st", loginHint: "a@b.test" }));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("scope")).toBe(
      "openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy",
    );
    expect(u.searchParams.get("state")).toBe("st");
    expect(u.searchParams.get("login_hint")).toBe("a@b.test");
  });

  it("troca o código: refresh token, validade e e-mail do id_token", async () => {
    const { google, fetch } = client(() =>
      json({ access_token: "at", refresh_token: "rt", expires_in: 3599, scope: "openid email", id_token: idToken({ email: "Gerente@Empresa.test", email_verified: true }) }),
    );
    const t = await google.exchangeCode("code123", "https://app.test/cb", NOW);
    expect(t).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: new Date(NOW.getTime() + 3599_000), email: "gerente@empresa.test", scopes: ["openid", "email"] });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://oauth2.googleapis.com/token");
    const body = new URLSearchParams(String(init!.body));
    expect(Object.fromEntries(body)).toMatchObject({ code: "code123", grant_type: "authorization_code", client_id: "cid", client_secret: "csecret" });
  });

  it("acesso revogado vira erro `revoked`, sem nova tentativa", async () => {
    const { google } = client(() => json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400));
    const err = await google.refresh("rt").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleError);
    expect(err).toMatchObject({ revoked: true, retryable: false, status: 400 });
  });

  it("id_token sem e-mail ou com e-mail não verificado não vale", () => {
    expect(emailFromIdToken(idToken({ sub: "1" }))).toBeNull();
    expect(emailFromIdToken(idToken({ email: "a@b.test", email_verified: false }))).toBeNull();
    expect(emailFromIdToken("lixo")).toBeNull();
  });
});

describe("agenda", () => {
  it("livre/ocupado da agenda principal", async () => {
    const { google, fetch } = client(() =>
      json({ calendars: { primary: { busy: [{ start: "2026-12-10T13:00:00Z", end: "2026-12-10T14:00:00Z" }] } } }),
    );
    const busy = await google.freeBusy("at", NOW, new Date("2026-12-11T00:00:00Z"));
    expect(busy).toEqual([{ start: new Date("2026-12-10T13:00:00Z"), end: new Date("2026-12-10T14:00:00Z") }]);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://www.googleapis.com/calendar/v3/freeBusy");
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer at");
    expect(JSON.parse(String(init!.body))).toEqual({ timeMin: NOW.toISOString(), timeMax: "2026-12-11T00:00:00.000Z", items: [{ id: "primary" }] });
  });

  it("cria o evento com sala do Meet, sem e-mail do Google, e lê o link", async () => {
    const { google, fetch } = client(() =>
      json({
        id: "ev1",
        iCalUID: "ev1@google.com",
        htmlLink: "https://calendar.google.com/x",
        conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:+1" }, { entryPointType: "video", uri: "https://meet.google.com/abc-defg-hij" }] },
      }),
    );
    const ev = await google.upsertEvent("at", {
      bookingId: "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000",
      title: "Diagnóstico",
      description: "Com Maria",
      start: NOW,
      end: new Date(NOW.getTime() + 30 * 60_000),
      timezone: "America/Sao_Paulo",
      attendee: { email: "maria@exemplo.test", name: "Maria" },
      meet: true,
      location: null,
    });
    expect(ev).toEqual({ id: "ev1", iCalUID: "ev1@google.com", meetUrl: "https://meet.google.com/abc-defg-hij", htmlLink: "https://calendar.google.com/x" });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=none");
    const body = JSON.parse(String(init!.body));
    expect(body.id).toBe("0190aaaabbbb7ccc8dddeeeeffff0000");
    expect(body.conferenceData.createRequest).toEqual({ requestId: "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000", conferenceSolutionKey: { type: "hangoutsMeet" } });
    expect(body.attendees).toEqual([{ email: "maria@exemplo.test", displayName: "Maria" }]);
    expect(init!.redirect).toBe("error");
  });

  it("evento que já existe (job repetido) é atualizado, não duplicado", async () => {
    const { google, fetch } = client((url, init) =>
      init.method === "POST" ? json({ error: { message: "The requested identifier already exists.", status: "ALREADY_EXISTS" } }, 409) : json({ id: "abc", hangoutLink: "https://meet.google.com/x" }),
    );
    const ev = await google.upsertEvent("at", {
      bookingId: "abc",
      title: "T",
      description: "",
      start: NOW,
      end: new Date(NOW.getTime() + 60_000),
      timezone: "UTC",
      attendee: null,
      meet: true,
      location: null,
    });
    expect(ev.meetUrl).toBe("https://meet.google.com/x");
    expect(fetch.mock.calls.map(([u, i]) => `${i!.method} ${String(u).split("?")[0]}`)).toEqual([
      "POST https://www.googleapis.com/calendar/v3/calendars/primary/events",
      "PATCH https://www.googleapis.com/calendar/v3/calendars/primary/events/abc",
    ]);
  });

  it("apagar evento que já sumiu conta como feito; erro 5xx pode tentar de novo", async () => {
    const gone = client(() => json({ error: { message: "Resource has been deleted", status: "GONE" } }, 410));
    await expect(gone.google.deleteEvent("at", "ev1")).resolves.toBeUndefined();
    const down = client(() => json({ error: { message: "Backend Error" } }, 503));
    await expect(down.google.deleteEvent("at", "ev1")).rejects.toMatchObject({ retryable: true, status: 503 });
  });
});

describe("teste da credencial (ADR 0039)", () => {
  it("invalid_grant = o Google reconheceu o cliente", async () => {
    const { google, fetch } = client(() => json({ error: "invalid_grant", error_description: "Malformed auth code." }, 400));
    expect(await google.checkCredentials("https://app.test/api/agenda/google/callback")).toEqual({ ok: true });
    const body = Object.fromEntries(new URLSearchParams(String(fetch.mock.calls[0]![1]!.body)));
    expect(body).toMatchObject({ client_id: "cid", client_secret: "csecret", grant_type: "authorization_code", redirect_uri: "https://app.test/api/agenda/google/callback" });
  });

  it("invalid_client = recusada", async () => {
    const { google } = client(() => json({ error: "invalid_client", error_description: "The OAuth client was not found." }, 401));
    expect(await google.checkCredentials("https://app.test/cb")).toMatchObject({ ok: false, reason: "recusada" });
  });

  it("rede fora ou 5xx = não deu para testar", async () => {
    const down = client(() => {
      throw new TypeError("fetch failed");
    });
    expect(await down.google.checkCredentials("https://app.test/cb")).toMatchObject({ ok: false, reason: "indisponivel" });
    const busy = client(() => json({ error: "internal_failure" }, 503));
    expect(await busy.google.checkCredentials("https://app.test/cb")).toMatchObject({ ok: false, reason: "indisponivel" });
  });
});
