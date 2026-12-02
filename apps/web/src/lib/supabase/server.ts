import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { SESSION_COOKIE_OPTIONS } from "./cookies";

/** Cliente Supabase Auth ligado aos cookies da requisição (Server Components, Actions, Route Handlers). */
export async function createSupabaseServer() {
  const cookieStore = await cookies();
  const e = env();
  return createServerClient(e.NEXT_PUBLIC_SUPABASE_URL, e.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    cookieOptions: SESSION_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, { ...options, ...SESSION_COOKIE_OPTIONS });
          }
        } catch {
          // Server Component não pode gravar cookies; o proxy.ts renova a sessão.
        }
      },
    },
  });
}

/**
 * Cliente administrativo do Auth (chave secreta). Só para operações de plataforma:
 * remover fator de MFA após código de recuperação, listar usuários no /admin.
 */
export function createSupabaseAdmin() {
  const e = env();
  return createClient(e.NEXT_PUBLIC_SUPABASE_URL, e.SUPABASE_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
