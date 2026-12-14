import { CheckIcon, SproutIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { getBrand } from "@/server/services/branding";

/** Telas públicas de autenticação: painel da marca à esquerda (telas largas) e o cartão à direita. */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const [t, brand] = await Promise.all([getTranslations("app"), getBrand()]);
  // Fase 12c: com marca própria, o nome e a frase são da agência (sem frase, a padrão).
  const name = brand.name;
  const tagline = brand.tagline || t("tagline");
  const benefits = [t("benefits.inbox"), t("benefits.pipeline"), t("benefits.ai")];
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <aside className="bg-sidebar text-sidebar-foreground relative hidden overflow-hidden p-12 lg:flex lg:flex-col">
        <p className="text-sidebar-primary flex items-center gap-2 text-2xl font-bold tracking-tight">
          <SproutIcon className="size-7" aria-hidden />
          {name}
        </p>
        <div className="relative z-10 my-auto max-w-md">
          <p className="text-5xl leading-tight font-bold tracking-tight text-white">{t("headline")}</p>
          <p className="mt-4 text-lg">{tagline}</p>
          <ul className="mt-8 grid gap-3 text-base">
            {benefits.map((b) => (
              <li key={b} className="flex items-center gap-3">
                <CheckIcon className="text-sidebar-primary size-5 shrink-0" aria-hidden />
                {b}
              </li>
            ))}
          </ul>
        </div>
        <Leaves />
      </aside>
      <main className="flex flex-col items-center justify-center gap-6 p-6">
        <div className="text-center lg:hidden">
          <p className="text-primary flex items-center justify-center gap-2 text-2xl font-bold tracking-tight">
            <SproutIcon className="size-6" aria-hidden />
            {name}
          </p>
          <p className="text-muted-foreground text-sm">{tagline}</p>
        </div>
        <div className="w-full max-w-sm">{children}</div>
      </main>
    </div>
  );
}

/** Folhas decorativas no canto do painel (só enfeite). */
function Leaves() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 400 400"
      className="pointer-events-none absolute -right-16 -bottom-16 size-[26rem] opacity-90"
    >
      <path d="M200 400 C 120 300, 150 170, 330 120 C 320 260, 270 340, 200 400 Z" fill="#b9f27c" />
      <path d="M200 400 C 250 310, 280 230, 330 120" stroke="#0b4f3f" strokeWidth="6" fill="none" opacity="0.5" />
      <path d="M150 400 C 40 360, 10 250, 90 170 C 150 250, 170 330, 150 400 Z" fill="#8fdc6a" opacity="0.75" />
      <path d="M260 400 C 300 330, 360 300, 400 300 C 390 360, 330 400, 260 400 Z" fill="#a7d8bd" opacity="0.6" />
    </svg>
  );
}
