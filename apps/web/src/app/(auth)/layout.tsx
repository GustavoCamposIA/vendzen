import { getTranslations } from "next-intl/server";

/** Telas públicas de autenticação: cartão centralizado. */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getTranslations("app");
  return (
    <main className="bg-muted/40 flex min-h-screen flex-col items-center justify-center gap-6 p-6">
      <div className="text-center">
        <p className="text-2xl font-bold tracking-tight">{t("name")}</p>
        <p className="text-muted-foreground text-sm">{t("tagline")}</p>
      </div>
      <div className="w-full max-w-sm">{children}</div>
    </main>
  );
}
