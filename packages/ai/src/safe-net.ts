import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { isPrivateAddress } from "@vendzen/core";
import { ProviderError } from "./types";

/**
 * Rede do provedor personalizado (ADR 0028): o endereço vem da empresa, então cada chamada
 * passa por aqui. Só https, só IP público (conferido na conexão, não só no DNS: sem rebinding),
 * sem seguir redirecionamento, resposta com tamanho limitado. O tempo limite fica com o SDK.
 */

const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const INTERNAL = "Endereço interno ou reservado: o provedor personalizado precisa de um endereço público.";

/** Só testes (NODE_ENV=test): troca a rede por um servidor simulado. */
let testFetch: typeof fetch | null = null;
export function setAiFetchForTests(fn: typeof fetch | null): void {
  if (process.env.NODE_ENV !== "test") throw new Error("setAiFetchForTests é só para testes.");
  testFetch = fn;
}

const unsafe = (message: string) => new ProviderError("bad_request", message, false);

function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "");
}

function checkShape(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw unsafe("Endereço do provedor inválido.");
  }
  if (url.protocol !== "https:") throw unsafe("O provedor personalizado precisa de um endereço https://.");
  if (url.username || url.password) throw unsafe("Endereço com usuário e senha não é aceito.");
  const host = hostOf(url);
  if (host === "localhost" || host.endsWith(".localhost")) throw unsafe(INTERNAL);
  // IP literal: o lookup não roda, então confere aqui.
  if ((/^[\d.]+$/.test(host) || host.includes(":")) && isPrivateAddress(host)) throw unsafe(INTERNAL);
  return url;
}

/** Ao salvar a chave: forma do endereço + DNS (todos os IPs públicos). */
export async function assertPublicEndpoint(raw: string): Promise<void> {
  const url = checkShape(raw);
  if (testFetch) return;
  const host = hostOf(url);
  if (/^[\d.]+$/.test(host) || host.includes(":")) return;
  let addrs: { address: string }[];
  try {
    addrs = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw unsafe(`Não achei o endereço ${host}. Confira se está certo.`);
  }
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw unsafe(INTERNAL);
}

const guardLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true, verbatim: true })
    .then((addrs) => {
      if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
        callback(unsafe(INTERNAL), "", 4);
        return;
      }
      if (options.all) callback(null, addrs);
      else callback(null, addrs[0]!.address, addrs[0]!.family);
    })
    .catch(() => callback(unsafe(`Não achei o endereço ${hostname}.`), "", 4));
};

function bodyOf(body: RequestInit["body"]): string | Buffer | undefined {
  if (body == null) return undefined;
  if (typeof body === "string") return body;
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  throw unsafe("Formato de envio não suportado no provedor personalizado.");
}

/** `fetch` para o SDK (OpenAI ou Anthropic) falar com o endereço da empresa. */
export const guardedFetch: typeof fetch = async (input, init) => {
  if (testFetch) return testFetch(input, init);
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = checkShape(raw);
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
  headers["accept-encoding"] = "identity";
  const body = bodyOf(init?.body);
  if (body != null) headers["content-length"] = String(Buffer.byteLength(body));
  const signal = init?.signal ?? undefined;

  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.request(url, { method: init?.method ?? "GET", headers, lookup: guardLookup }, (res) => {
      const status = res.statusCode ?? 0;
      const out = new Headers();
      for (const [k, v] of Object.entries(res.headers)) {
        if (v == null) continue;
        for (const one of Array.isArray(v) ? v : [v]) out.append(k, one);
      }
      // Redirecionamento não é seguido: o SDK recebe o 3xx e trata como erro.
      if ([101, 103, 204, 205, 304].includes(status)) {
        res.resume();
        return resolve(new Response(null, { status, statusText: res.statusMessage, headers: out }));
      }
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_RESPONSE_BYTES) res.destroy(unsafe("Resposta do provedor grande demais."));
      });
      resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, statusText: res.statusMessage, headers: out }));
    });
    const onAbort = () => req.destroy(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    signal?.addEventListener("abort", onAbort, { once: true });
    req.on("close", () => signal?.removeEventListener("abort", onAbort));
    req.on("error", reject);
    if (body != null) req.write(body);
    req.end();
  });
};
