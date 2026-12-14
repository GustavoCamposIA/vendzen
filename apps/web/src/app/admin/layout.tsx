import Link from "next/link";
import { ArrowLeftIcon } from "lucide-react";
import { signOutAction } from "@/app/(auth)/actions";
import { AdminCrumbs } from "@/components/admin/admin-crumbs";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { requirePlatformAdmin } from "@/server/session";
import { getConsolePulse } from "@/server/services/updates";
import { brandName } from "@/server/services/branding";

export async function generateMetadata() {
  const brand = await brandName();
  return { title: { default: "Admin", template: `%s · Admin · ${brand}` } };
}

/** Console do platform admin (dono da instalação SaaS): barra lateral própria, mais funda que a do app. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePlatformAdmin();
  const [pulse, brand] = await Promise.all([getConsolePulse(), brandName()]);
  return (
    <div data-console className="contents">
      <SidebarProvider>
        <AdminSidebar user={{ email: user.email, fullName: user.fullName }} pulse={pulse} brand={brand} signOut={signOutAction} />
        <SidebarInset>
          <header className="bg-card/75 sticky top-0 z-10 flex h-13 items-center gap-2 border-b border-border/70 px-4 shadow-[0_1px_0_rgb(255_255_255/0.6)_inset] backdrop-blur-md">
            <SidebarTrigger aria-label="Abrir/fechar menu" />
            <Separator orientation="vertical" className="h-4" />
            <AdminCrumbs />
            <div className="ml-auto">
              <Button asChild variant="outline" size="sm">
                <Link href="/inicio">
                  <ArrowLeftIcon aria-hidden /> Voltar ao app
                </Link>
              </Button>
            </div>
          </header>
          <div className="mx-auto grid w-full max-w-6xl gap-6 p-6 pb-12 lg:px-8">{children}</div>
        </SidebarInset>
      </SidebarProvider>
    </div>
  );
}
