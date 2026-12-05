import Link from "next/link";
import { NOTIFICATION_KINDS, NOTIFICATION_KIND_LABELS, type NotificationKind } from "@vendzen/core";
import { CheckCheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/app-shell/page-header";
import { RealtimeRefresh } from "@/components/realtime";
import { NotificationKindIcon } from "@/components/notifications/notification-icon";
import { requireOrg } from "@/server/session";
import { getOrganization } from "@/server/services/organizations";
import { listNotifications } from "@/server/services/notifications";
import { markAllNotificationsReadAction } from "./actions";
import { OpenNotification } from "./open-notification";

export const metadata = { title: "Avisos" };

type Search = { unread?: string; kind?: string; before?: string };

function hrefWith(sp: Search, patch: Partial<Search>): string {
  const next = { ...sp, ...patch };
  const qs = new URLSearchParams(Object.entries(next).filter((e): e is [string, string] => !!e[1]));
  const s = qs.toString();
  return s ? `/avisos?${s}` : "/avisos";
}

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { ctx } = await requireOrg();
  const sp = await searchParams;
  const kind = NOTIFICATION_KINDS.includes(sp.kind as NotificationKind) ? (sp.kind as NotificationKind) : undefined;
  const unreadOnly = sp.unread === "1";
  const [org, page] = await Promise.all([
    getOrganization(ctx),
    listNotifications(ctx, { unread: unreadOnly, kind, before: sp.before, limit: 50 }),
  ]);
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: org.timezone });
  const last = page.items.at(-1);

  return (
    <>
      <RealtimeRefresh kinds={["notification"]} />
      <PageHeader
        title="Avisos"
        description="O que precisa de você: conversas atribuídas, clientes que a IA passou, tarefas vencendo, reuniões e avisos das automações. Escolha o que receber em Minha conta → Avisos."
        actions={
          page.unread > 0 ? (
            <form action={markAllNotificationsReadAction}>
              <Button type="submit" variant="outline">
                <CheckCheckIcon aria-hidden /> Marcar todos como lidos
              </Button>
            </form>
          ) : null
        }
      />
      <nav aria-label="Filtros" className="flex flex-wrap gap-2 text-sm">
        <Button asChild size="sm" variant={!unreadOnly ? "secondary" : "ghost"}>
          <Link href={hrefWith(sp, { unread: undefined, before: undefined })} aria-current={!unreadOnly ? "page" : undefined}>
            Todos
          </Link>
        </Button>
        <Button asChild size="sm" variant={unreadOnly ? "secondary" : "ghost"}>
          <Link href={hrefWith(sp, { unread: "1", before: undefined })} aria-current={unreadOnly ? "page" : undefined}>
            Não lidos ({page.unread})
          </Link>
        </Button>
        <span className="bg-border mx-1 w-px" aria-hidden />
        <Button asChild size="sm" variant={!kind ? "secondary" : "ghost"}>
          <Link href={hrefWith(sp, { kind: undefined, before: undefined })}>Todos os tipos</Link>
        </Button>
        {NOTIFICATION_KINDS.map((k) => (
          <Button key={k} asChild size="sm" variant={kind === k ? "secondary" : "ghost"}>
            <Link href={hrefWith(sp, { kind: k, before: undefined })} aria-current={kind === k ? "page" : undefined}>
              {NOTIFICATION_KIND_LABELS[k]}
            </Link>
          </Button>
        ))}
      </nav>
      <Card>
        <CardContent className="p-0">
          {page.items.length === 0 ? (
            <p className="text-muted-foreground p-6 text-center text-sm">{unreadOnly ? "Nenhum aviso não lido." : "Nenhum aviso por aqui."}</p>
          ) : (
            <ul className="divide-y">
              {page.items.map((n) => (
                <li key={n.id}>
                  <OpenNotification id={n.id} href={n.href} read={!!n.read_at}>
                    <div className="hover:bg-muted/50 flex gap-3 px-4 py-3">
                      <NotificationKindIcon kind={n.kind} className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className={n.read_at ? "text-muted-foreground text-sm" : "text-sm font-medium"}>{n.title}</p>
                        {n.body && <p className="text-muted-foreground text-sm">{n.body}</p>}
                        <p className="text-muted-foreground text-xs">
                          {NOTIFICATION_KIND_LABELS[n.kind]} · {fmt.format(new Date(n.created_at))}
                        </p>
                      </div>
                      {!n.read_at && <span className="bg-primary mt-1.5 size-2 shrink-0 rounded-full" aria-label="não lido" />}
                    </div>
                  </OpenNotification>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {page.hasMore && last && (
        <div className="flex justify-center">
          <Button asChild variant="outline">
            <Link href={hrefWith(sp, { before: new Date(last.created_at).toISOString() })}>Mais antigos</Link>
          </Button>
        </div>
      )}
    </>
  );
}
