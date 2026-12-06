/**
 * Cliente do Google Agenda + Meet (Fase 8a, ADR 0032). Só servidor e worker. Endereços fixos do
 * Google (nada vindo do usuário vira URL). O app OAuth é da instalação (GOOGLE_CLIENT_ID /
 * GOOGLE_CLIENT_SECRET); cada pessoa conecta a própria conta e o refresh token fica cifrado.
 *
 * Os eventos são criados com `sendUpdates=none`: quem avisa o convidado é o nosso e-mail (com o
 * .ics de mesmo UID), para o texto, o idioma e o link de remarcar serem nossos.
 */

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const GOOGLE_CALENDAR_API = "https://www.googleapis.com/calendar/v3";

/** Ler livre/ocupado e criar/alterar os eventos que nós marcamos. Nada além disso. */
export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.freebusy",
] as const;

export class GoogleError extends Error {
  override name = "GoogleError";
  constructor(
    message: string,
    readonly status: number,
    /** Vale a pena tentar de novo (rede, 5xx, 429). */
    readonly retryable: boolean,
    /** A pessoa revogou o acesso ou o token expirou de vez: precisa conectar de novo. */
    readonly revoked = false,
  ) {
    super(message);
  }
}

type FetchLike = typeof fetch;

export type GoogleClientOptions = {
  clientId: string;
  clientSecret: string;
  fetch?: FetchLike;
  timeoutMs?: number;
};

export type GoogleTokens = {
  accessToken: string;
  /** Só vem na primeira autorização (com `prompt=consent`). */
  refreshToken: string | null;
  expiresAt: Date;
  email: string | null;
  scopes: string[];
};

export type GoogleEventInput = {
  /** Usado como requestId do Meet: a mesma reunião nunca cria duas salas. */
  bookingId: string;
  title: string;
  description: string;
  start: Date;
  end: Date;
  timezone: string;
  attendee: { email: string; name: string } | null;
  /** true = cria a sala do Google Meet. */
  meet: boolean;
  location: string | null;
};

export type GoogleEvent = {
  id: string;
  iCalUID: string | null;
  meetUrl: string | null;
  htmlLink: string | null;
};

/**
 * Id do evento no Google a partir do id da reunião (hex cabe no base32hex que o Google aceita).
 * Id fixo = criar duas vezes dá 409 em vez de evento duplicado: o job pode repetir sem medo.
 */
export function googleEventIdFor(bookingId: string): string {
  return bookingId.replace(/-/g, "").toLowerCase();
}

/** URL de consentimento. `state` amarra a volta à pessoa e à organização (assinado por quem chama). */
export function googleAuthUrl(opts: { clientId: string; redirectUri: string; state: string; loginHint?: string | null }): string {
  const p = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: opts.state,
  });
  if (opts.loginHint) p.set("login_hint", opts.loginHint);
  return `${GOOGLE_AUTH_URL}?${p.toString()}`;
}

/** E-mail do id_token. Veio direto do endpoint de token do Google por TLS: não precisa conferir assinatura. */
export function emailFromIdToken(idToken: string | undefined | null): string | null {
  const part = idToken?.split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { email?: unknown; email_verified?: unknown };
    return typeof json.email === "string" && json.email_verified !== false ? json.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

function meetUrlOf(ev: { hangoutLink?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } }): string | null {
  const video = ev.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri;
  return video ?? ev.hangoutLink ?? null;
}

export type GoogleCredentialCheck = { ok: true } | { ok: false; reason: "recusada" | "indisponivel"; message: string };

export class GoogleCalendarClient {
  /** ID do cliente OAuth em uso (vai na URL de consentimento). */
  readonly clientId: string;
  private readonly clientSecret: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(opts: GoogleClientOptions) {
    this.clientId = opts.clientId;
    this.clientSecret = opts.clientSecret;
    this.fetchImpl = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  private async call(url: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      throw new GoogleError(`Google indisponível: ${(e as Error).message}`, 0, true);
    }
    return res;
  }

  private async fail(res: Response, what: string): Promise<never> {
    const text = await res.text().catch(() => "");
    let code = "";
    let message = text.slice(0, 300);
    try {
      const parsed = JSON.parse(text) as { error?: string | { message?: string; status?: string }; error_description?: string };
      if (typeof parsed.error === "string") {
        code = parsed.error;
        message = parsed.error_description ?? parsed.error;
      } else if (parsed.error) {
        code = parsed.error.status ?? "";
        message = parsed.error.message ?? message;
      }
    } catch {
      // corpo não é JSON
    }
    const revoked = code === "invalid_grant" || res.status === 401;
    throw new GoogleError(`${what} (${res.status}): ${message}`, res.status, res.status >= 500 || res.status === 429, revoked);
  }

  private async token(body: Record<string, string>, what: string) {
    const res = await this.call(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, ...body }).toString(),
    });
    if (!res.ok) await this.fail(res, what);
    return (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string };
  }

  /** Troca o código da volta do consentimento pelos tokens. */
  async exchangeCode(code: string, redirectUri: string, now = new Date()): Promise<GoogleTokens> {
    const t = await this.token({ code, redirect_uri: redirectUri, grant_type: "authorization_code" }, "Troca do código do Google");
    return {
      accessToken: t.access_token,
      refreshToken: t.refresh_token ?? null,
      expiresAt: new Date(now.getTime() + (t.expires_in ?? 3600) * 1000),
      email: emailFromIdToken(t.id_token),
      scopes: (t.scope ?? "").split(" ").filter(Boolean),
    };
  }

  /**
   * Confere se o Google reconhece o ID e o segredo (ADR 0039), trocando um código falso:
   * `invalid_grant` = cliente reconhecido, só o código é ruim; `invalid_client` = credencial recusada.
   */
  async checkCredentials(redirectUri: string): Promise<GoogleCredentialCheck> {
    const res = await this.call(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code: "vendzen-teste-de-credencial",
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }).toString(),
    }).catch((e: unknown) => e as GoogleError);
    if (res instanceof GoogleError) return { ok: false, reason: "indisponivel", message: "Não deu para falar com o Google agora." };
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    const code = typeof body.error === "string" ? body.error : "";
    if (code === "invalid_grant" || code === "redirect_uri_mismatch") return { ok: true };
    if (code === "invalid_client" || code === "unauthorized_client" || res.status === 401) {
      return { ok: false, reason: "recusada", message: "O Google recusou o ID ou a chave secreta. Confira se copiou os dois do mesmo cliente OAuth." };
    }
    if (res.status >= 500 || res.status === 429) return { ok: false, reason: "indisponivel", message: "O Google não respondeu direito agora." };
    return { ok: false, reason: "recusada", message: `O Google respondeu de um jeito inesperado (${code || res.status}).` };
  }

  /** Token de acesso novo a partir do refresh token. `revoked` = a pessoa precisa conectar de novo. */
  async refresh(refreshToken: string, now = new Date()): Promise<{ accessToken: string; expiresAt: Date; scopes: string[] }> {
    const t = await this.token({ refresh_token: refreshToken, grant_type: "refresh_token" }, "Renovação do acesso ao Google");
    return {
      accessToken: t.access_token,
      expiresAt: new Date(now.getTime() + (t.expires_in ?? 3600) * 1000),
      scopes: (t.scope ?? "").split(" ").filter(Boolean),
    };
  }

  /** Desconectar: avisa o Google. Token que já não vale também conta como desconectado. */
  async revoke(token: string): Promise<void> {
    const res = await this.call(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
    if (!res.ok && res.status !== 400) await this.fail(res, "Desconexão do Google");
  }

  private async api<T>(accessToken: string, method: string, path: string, body?: unknown): Promise<T | null> {
    const res = await this.call(`${GOOGLE_CALENDAR_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) await this.fail(res, "Google Agenda");
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : null;
  }

  /** Horários ocupados da agenda (principal, por padrão) no intervalo. */
  async freeBusy(accessToken: string, from: Date, to: Date, calendarId = "primary"): Promise<{ start: Date; end: Date }[]> {
    const r = await this.api<{ calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: { reason?: string }[] }> }>(
      accessToken,
      "POST",
      "/freeBusy",
      { timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: calendarId }] },
    );
    const cal = r?.calendars?.[calendarId];
    if (cal?.errors?.length) throw new GoogleError(`Google Agenda: ${cal.errors.map((e) => e.reason).join(", ")}`, 200, true);
    return (cal?.busy ?? []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
  }

  private eventBody(input: GoogleEventInput) {
    return {
      summary: input.title,
      description: input.description,
      start: { dateTime: input.start.toISOString(), timeZone: input.timezone },
      end: { dateTime: input.end.toISOString(), timeZone: input.timezone },
      attendees: input.attendee ? [{ email: input.attendee.email, displayName: input.attendee.name }] : [],
      location: input.location ?? undefined,
      guestsCanModify: false,
      guestsCanInviteOthers: false,
      extendedProperties: { private: { vendzen_booking_id: input.bookingId } },
      ...(input.meet
        ? { conferenceData: { createRequest: { requestId: input.bookingId, conferenceSolutionKey: { type: "hangoutsMeet" } } } }
        : {}),
    };
  }

  private toEvent(ev: { id: string; iCalUID?: string; htmlLink?: string } & Parameters<typeof meetUrlOf>[0]): GoogleEvent {
    return { id: ev.id, iCalUID: ev.iCalUID ?? null, meetUrl: meetUrlOf(ev), htmlLink: ev.htmlLink ?? null };
  }

  /** Cria o evento (id fixo pela reunião); se já existe, atualiza. */
  async upsertEvent(accessToken: string, input: GoogleEventInput, calendarId = "primary"): Promise<GoogleEvent> {
    const id = googleEventIdFor(input.bookingId);
    try {
      const ev = await this.api<Parameters<GoogleCalendarClient["toEvent"]>[0]>(
        accessToken,
        "POST",
        `/calendars/${encodeURIComponent(calendarId)}/events?conferenceDataVersion=1&sendUpdates=none`,
        { id, ...this.eventBody(input) },
      );
      return this.toEvent(ev!);
    } catch (e) {
      if (e instanceof GoogleError && e.status === 409) return this.patchEvent(accessToken, id, input, calendarId);
      throw e;
    }
  }

  async patchEvent(accessToken: string, eventId: string, input: GoogleEventInput, calendarId = "primary"): Promise<GoogleEvent> {
    const ev = await this.api<Parameters<GoogleCalendarClient["toEvent"]>[0]>(
      accessToken,
      "PATCH",
      `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?conferenceDataVersion=1&sendUpdates=none`,
      this.eventBody(input),
    );
    return this.toEvent(ev!);
  }

  /** Apagar o evento. Já apagado (404/410) conta como feito. */
  async deleteEvent(accessToken: string, eventId: string, calendarId = "primary"): Promise<void> {
    try {
      await this.api(accessToken, "DELETE", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=none`);
    } catch (e) {
      if (e instanceof GoogleError && (e.status === 404 || e.status === 410)) return;
      throw e;
    }
  }
}
