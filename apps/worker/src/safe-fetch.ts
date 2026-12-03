import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { isPrivateAddress } from "@vendzen/core";

/**
 * HTTP para endereço dado pelo usuário, sem SSRF: só IP público (conferido na conexão, não
 * só no DNS), poucos redirecionamentos, tamanho e tempo limitados. Usado pela base de
 * conhecimento (página da web) e pela ação "chamar webhook" das automações.
 */

export type SafeRequest = {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  maxBytes: number;
  /** Redirecionamentos seguidos (só GET; POST não segue). */
  redirects?: number;
  /** Mensagens de erro para quem chama (o tipo do erro decide se tenta de novo). */
  fail: (message: string) => Error;
  /** Só testes: aceita endereço interno. Recusado em produção. */
  allowPrivate?: boolean;
};

export type SafeResponse = { status: number; body: Buffer; contentType: string; finalUrl: string };

function guardLookup(fail: SafeRequest["fail"], allowPrivate: boolean): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname, { all: true, verbatim: true })
      .then((addrs) => {
        const blocked = allowPrivate ? undefined : addrs.find((a) => isPrivateAddress(a.address));
        if (!addrs.length || blocked) {
          callback(fail("Endereço interno ou reservado: só endereços públicos são aceitos."), "", 4);
          return;
        }
        if (options.all) callback(null, addrs);
        else callback(null, addrs[0]!.address, addrs[0]!.family);
      })
      .catch((e: Error) => callback(Object.assign(fail(`Não achei o endereço ${hostname}.`), { cause: e }), "", 4));
  };
}

export async function safeRequest(req: SafeRequest): Promise<SafeResponse> {
  const { fail } = req;
  const allowPrivate = !!req.allowPrivate;
  if (allowPrivate && process.env.NODE_ENV === "production") throw new Error("allowPrivate é só para testes.");
  let target: URL;
  try {
    target = new URL(req.url);
  } catch {
    throw fail("Endereço inválido.");
  }
  if (!["http:", "https:"].includes(target.protocol)) throw fail("Use um endereço http(s).");
  if (target.username || target.password) throw fail("Endereço com usuário e senha não é aceito.");
  // IP literal: o lookup não roda, então confere aqui.
  const host = target.hostname.replace(/^\[|\]$/g, "");
  if (!allowPrivate && /^[\d.]+$|:/.test(host) && isPrivateAddress(host)) throw fail("Endereço interno ou reservado: só endereços públicos são aceitos.");

  const method = req.method ?? "GET";
  const redirects = req.redirects ?? 3;
  const lib = target.protocol === "https:" ? https : http;
  const tooBig = () => fail(`Resposta grande demais (limite de ${req.maxBytes >= 1 << 20 ? `${Math.round(req.maxBytes / (1 << 20))} MB` : `${Math.round(req.maxBytes / 1024)} KB`}).`);
  const failOf = (e: unknown): unknown => {
    const cause = (e as { cause?: unknown }).cause;
    return cause instanceof Error && cause !== e && cause.constructor === fail("x").constructor ? cause : e;
  };

  return new Promise((resolve, reject) => {
    const r = lib.request(
      target,
      {
        method,
        lookup: guardLookup(fail, allowPrivate),
        timeout: req.timeoutMs,
        headers: { "accept-encoding": "identity", ...req.headers, ...(req.body != null ? { "content-length": String(Buffer.byteLength(req.body)) } : {}) },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (method === "GET" && status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects <= 0) return reject(fail("Redirecionamentos demais."));
          const next = new URL(res.headers.location, target).toString();
          return void safeRequest({ ...req, url: next, redirects: redirects - 1 }).then(resolve, reject);
        }
        const declared = Number(res.headers["content-length"] ?? 0);
        if (declared > req.maxBytes) {
          res.destroy();
          return reject(tooBig());
        }
        const parts: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > req.maxBytes) {
            res.destroy();
            reject(tooBig());
            return;
          }
          parts.push(c);
        });
        res.on("end", () => resolve({ status, body: Buffer.concat(parts), contentType: String(res.headers["content-type"] ?? ""), finalUrl: target.toString() }));
        res.on("error", reject);
      },
    );
    r.on("timeout", () => r.destroy(fail("O endereço demorou demais para responder.")));
    r.on("error", (e) => reject(failOf(e)));
    if (req.body != null) r.write(req.body);
    r.end();
  });
}
