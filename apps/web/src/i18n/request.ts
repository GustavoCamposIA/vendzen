import { getRequestConfig } from "next-intl/server";

/**
 * i18n sem prefixo de idioma na URL: o idioma vem da organização/usuário.
 * Fase 1: só pt-BR. Para EN/ES, adicione messages/<locale>.json e resolva o locale aqui.
 */
export const SUPPORTED_LOCALES = ["pt-BR"] as const;
export const DEFAULT_LOCALE = "pt-BR";

export default getRequestConfig(async () => {
  const locale = DEFAULT_LOCALE;
  return {
    locale,
    timeZone: "America/Sao_Paulo",
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
