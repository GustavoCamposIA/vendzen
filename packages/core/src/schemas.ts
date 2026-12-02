import { z } from "zod";
import { ORG_ROLES } from "./rbac";

// Qualquer uuid do Postgres (8-4-4-4-12 hex). z.uuid() exige versão/variante RFC e recusaria ids válidos no banco.
export const uuidSchema = z.guid({ message: "Identificador inválido." });
export const orgRoleSchema = z.enum(ORG_ROLES);

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$/, "Use letras minúsculas, números e hífen (2–48).");

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(2, "Mínimo de 2 caracteres.").max(120),
  slug: slugSchema.optional(),
});

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const updateOrganizationSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    timezone: z.string().refine(isValidTimeZone, "Fuso horário inválido."),
    currency: z.string().trim().toUpperCase().length(3),
    locale: z.enum(["pt-BR", "en", "es"]),
    mfa_required: z.boolean(),
    media_retention_days: z.number().int().min(7).max(3650),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nada para atualizar.");

export const createInvitationSchema = z.object({
  email: z.email("E-mail inválido.").trim().toLowerCase(),
  role: orgRoleSchema.default("agent"),
});

export const updateMemberSchema = z
  .object({ role: orgRoleSchema, status: z.enum(["active", "disabled"]) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nada para atualizar.");

export const createApiTokenSchema = z.object({
  name: z.string().trim().min(1).max(80),
  max_role: orgRoleSchema.default("agent"),
  expires_in_days: z.number().int().min(1).max(3650).nullable().default(365),
  daily_request_limit: z.number().int().positive().nullable().default(null),
});

export const passwordSchema = z
  .string()
  .min(10, "Mínimo de 10 caracteres.")
  .regex(/[a-z]/, "Inclua uma letra minúscula.")
  .regex(/[A-Z]/, "Inclua uma letra maiúscula.")
  .regex(/\d/, "Inclua um número.");

export const signUpSchema = z.object({
  full_name: z.string().trim().min(2, "Informe seu nome.").max(120),
  email: z.email("E-mail inválido.").trim().toLowerCase(),
  password: passwordSchema,
});

export const signInSchema = z.object({
  email: z.email("E-mail inválido.").trim().toLowerCase(),
  password: z.string().min(1, "Informe a senha."),
});

export const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Código de 6 dígitos.");

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});
