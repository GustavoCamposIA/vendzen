import "server-only";
import { cache } from "react";
import { logger } from "@/lib/logger";
import { getPlatformSettings } from "../session";

/**
 * Marca da instalação (Fase 12c, ADR 0043): o nome da agência no lugar de "Vendzen". Dado da
 * plataforma (não de tenant): lido por service role, uma vez por requisição. Falhou → "Vendzen".
 */
export const DEFAULT_BRAND = "Vendzen";

export const getBrand = cache(async (): Promise<{ name: string; tagline: string }> => {
  try {
    const s = await getPlatformSettings();
    return { name: s.brand_name || DEFAULT_BRAND, tagline: s.brand_tagline ?? "" };
  } catch (e) {
    logger.warn({ err: (e as Error).message }, "marca da plataforma indisponível; usando a padrão");
    return { name: DEFAULT_BRAND, tagline: "" };
  }
});

export async function brandName(): Promise<string> {
  return (await getBrand()).name;
}
