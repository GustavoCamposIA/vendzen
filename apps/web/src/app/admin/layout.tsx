import Link from "next/link";
import { Button } from "@/components/ui/button";
import { requirePlatformAdmin } from "@/server/session";
import { hasPendingUpdate } from "@/server/services/updates";

export const metadata = { title: { default: "Admin", template: "%s · Admin · Vendzen" } };

const LINKS = [
  { href: "/admin", label: "Visão geral" },
  { href: "/admin/organizacoes", label: "Organizações" },
  { href: "/admin/usuarios", label: "Usuários" },
  { href: "/admin/configuracoes", label: "Configurações" },
  { href: "/admin/integracoes", label: "Integrações" },
  { href: "/admin/atualizacoes", label: "Atualizações" },
  { href: "/admin/backups", label: "Backups" },
];

/** Área do platform admin (dono da instalação SaaS). */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requirePlatformAdmin();
  const updateAvailable = await hasPendingUpdate();
  return (
    <div className="min-h-screen">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-6 py-3">
        <span className="font-bold">Vendzen · Admin da plataforma</span>
        <nav aria-label="Admin" className="flex flex-wrap gap-1">
          {LINKS.map((l) => (
            <Button key={l.href} asChild variant="ghost" size="sm">
              <Link href={l.href}>
                {l.label}
                {l.href === "/admin/atualizacoes" && updateAvailable ? (
                  <span className="bg-primary size-2 rounded-full" role="img" aria-label="versão nova disponível" />
                ) : null}
              </Link>
            </Button>
          ))}
          <Button asChild variant="outline" size="sm">
            <Link href="/inicio">Voltar ao app</Link>
          </Button>
        </nav>
      </header>
      <main className="mx-auto grid w-full max-w-6xl gap-6 p-6">{children}</main>
    </div>
  );
}
