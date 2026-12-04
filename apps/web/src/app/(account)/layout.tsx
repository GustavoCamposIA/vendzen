import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { redirect } from "next/navigation";
import { AppFrame } from "@/components/app-shell/app-frame";
import { getMfaState, getOrgSessionIfReady, requireUser } from "@/server/session";
import { signOutAction } from "../(auth)/actions";

/**
 * Telas da conta do usuário. Quem já pode entrar no app (tem empresa e cumpriu a política de MFA) as vê
 * com a barra lateral. Sem empresa, ou com o autenticador obrigatório ainda por cadastrar, ficam num
 * cabeçalho simples (a barra lateral levaria a telas que mandariam de volta para cá).
 */
export default async function AccountLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  // Quem tem autenticador precisa passar pelo código antes de mexer na conta (senha, MFA).
  const mfa = await getMfaState();
  if (mfa.hasFactor && !mfa.satisfied) redirect("/mfa?next=/conta");

  const session = await getOrgSessionIfReady(user);
  if (session) {
    return (
      <AppFrame session={session}>
        <div className="mx-auto w-full max-w-2xl">{children}</div>
      </AppFrame>
    );
  }

  const t = await getTranslations("nav");
  return (
    <div className="min-h-screen">
      <header className="flex items-center justify-between border-b px-6 py-3">
        <Link href="/inicio" className="text-primary text-lg font-bold tracking-tight">
          Vendzen
        </Link>
        <nav aria-label="Conta" className="flex items-center gap-1 text-sm">
          <Button asChild variant="ghost" size="sm">
            <Link href="/conta">{t("account")}</Link>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link href="/conta/seguranca">{t("security")}</Link>
          </Button>
          <span className="text-muted-foreground hidden px-2 sm:inline">{user.email}</span>
          <form action={signOutAction}>
            <Button variant="outline" size="sm" type="submit">
              {t("signOut")}
            </Button>
          </form>
        </nav>
      </header>
      <main className="mx-auto w-full max-w-2xl p-6">{children}</main>
    </div>
  );
}
