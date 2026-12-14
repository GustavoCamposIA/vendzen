import { AiAlerts } from "@/components/ai/ai-alerts";
import { RealtimeProvider } from "@/components/realtime";
import { cookies } from "next/headers";
import { AppSidebar } from "@/components/app-shell/app-sidebar";
import { NAV_CLOSED_COOKIE } from "@/components/app-shell/nav";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Separator } from "@/components/ui/separator";
import type { OrgSession } from "@/server/session";
import { signOutAction } from "@/app/(auth)/actions";
import { switchOrganizationAction } from "@/app/(account)/actions";
import { hasPendingUpdate } from "@/server/services/updates";
import { brandName } from "@/server/services/branding";
import { HeaderCrumbs } from "@/components/app-shell/page-header";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { getNotificationPreferences, unreadNotificationCount } from "@/server/services/notifications";

/** Barra lateral + cabeçalho do app. Usado pelo app e pelas telas de conta de quem já tem empresa. */
export async function AppFrame({ session, children }: { session: OrgSession; children: React.ReactNode }) {
  // Aviso de versão nova só para quem pode atualizar (ADR 0034).
  const updateAvailable = session.isPlatformAdmin ? await hasPendingUpdate() : false;
  // Grupos fechados da barra lateral (só chaves conhecidas do formato; o resto é ignorado).
  const closedGroups = ((await cookies()).get(NAV_CLOSED_COOKIE)?.value ?? "")
    .split(".")
    .filter((k) => /^[a-z]{1,20}$/.test(k));
  // Sino de avisos (ADR 0035): o número inicial e as preferências de som e do navegador.
  const [unread, prefs, brand] = await Promise.all([unreadNotificationCount(session.ctx), getNotificationPreferences(session.ctx), brandName()]);
  return (
    <RealtimeProvider key={session.membership.orgId}>
      <SidebarProvider>
        <AppSidebar
          org={{
            id: session.membership.orgId,
            name: session.membership.name,
            role: session.membership.role,
          }}
          orgs={session.memberships.map((m) => ({ id: m.orgId, name: m.name }))}
          user={{ email: session.user.email, fullName: session.user.fullName }}
          isPlatformAdmin={session.isPlatformAdmin}
          updateAvailable={updateAvailable}
          brand={brand}
          closedGroups={closedGroups}
          switchOrg={switchOrganizationAction}
          signOut={signOutAction}
        />
        <SidebarInset>
          <header className="bg-card/75 sticky top-0 z-10 flex h-13 items-center gap-2 border-b border-border/70 px-4 shadow-[0_1px_0_rgb(255_255_255/0.6)_inset] backdrop-blur-md">
            <SidebarTrigger aria-label="Abrir/fechar menu" />
            <Separator orientation="vertical" className="h-4" />
            <HeaderCrumbs orgName={session.membership.name} />
            <div className="ml-auto">
              <NotificationBell initialUnread={unread} sound={prefs.sound} browser={prefs.browser} />
            </div>
          </header>
          <AiAlerts ctx={session.ctx} />
          {/* Telas de trabalho (inbox) marcam `data-full-width` e ocupam a largura toda. */}
          <div className="mx-auto grid w-full max-w-6xl gap-6 p-6 pb-12 has-[[data-full-width]]:max-w-none has-[[data-full-width]]:p-2 lg:px-8">{children}</div>
        </SidebarInset>
      </SidebarProvider>
    </RealtimeProvider>
  );
}
