import path from "node:path";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];

const nextConfig: NextConfig = {
  // Cache Components fica desligado: quase toda tela é por usuário/tenant e cache de servidor
  // mal chaveado vaza dados entre tenants. Ver docs/adr/0007.
  transpilePackages: ["@vendzen/core", "@vendzen/db"],
  // Imagem Docker de produção (infra/Dockerfile, ADR 0025): servidor enxuto com só o necessário.
  ...(process.env.VENDZEN_STANDALONE ? { output: "standalone" as const, outputFileTracingRoot: path.join(import.meta.dirname, "../..") } : {}),
  serverExternalPackages: ["pg", "pino", "nodemailer"],
  experimental: {
    authInterrupts: true,
    // Anexos de lead (até 20 MB) e planilhas de importação (até 15 MB) chegam por Server Action.
    serverActions: { bodySizeLimit: "21mb" },
    proxyClientMaxBodySize: "21mb",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");
export default withNextIntl(nextConfig);
