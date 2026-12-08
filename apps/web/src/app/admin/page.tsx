import Link from "next/link";
import {
  ArrowRightIcon,
  BotIcon,
  Building2Icon,
  CheckCircle2Icon,
  CircleAlertIcon,
  CircleDashedIcon,
  MessagesSquareIcon,
  SmartphoneIcon,
  UsersIcon,
} from "lucide-react";
import { formatBytes } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActivityChart } from "@/components/admin/activity-chart";
import { Initials, StatCard } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/datetime";
import { getPlatformSettings, requirePlatformAdmin } from "@/server/session";
import { getBackupOverview } from "@/server/services/backups";
import { platformOverview } from "@/server/services/platform-admin";
import { getGoogleIntegrationStatus } from "@/server/services/platform-integrations";
import { getConsolePulse } from "@/server/services/updates";

export const metadata = { title: "Visão geral" };

const TZ = "America/Sao_Paulo";
const NUM = new Intl.NumberFormat("pt-BR");
const USD = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

type Health = "ok" | "atencao" | "off";
type HealthItem = { label: string; detail: string; state: Health; href: string };

const HEALTH_ICON = {
  ok: { Icon: CheckCircle2Icon, className: "text-primary", sr: "em dia" },
  atencao: { Icon: CircleAlertIcon, className: "text-amber-600 dark:text-amber-400", sr: "pede atenção" },
  off: { Icon: CircleDashedIcon, className: "text-muted-foreground", sr: "não configurado" },
} as const;

function greeting(now: Date) {
  const h = Number(new Intl.DateTimeFormat("pt-BR", { hour: "numeric", hourCycle: "h23", timeZone: TZ }).format(now));
  return h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
}

/** Nunca derruba a visão geral: um bloco sem dado vira "sem dado". */
async function safe<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

export default async function AdminHome() {
  const user = await requirePlatformAdmin();
  const now = new Date();
  const [o, pulse, backups, google, settings] = await Promise.all([
    platformOverview(),
    getConsolePulse(now),
    safe(getBackupOverview(now)),
    safe(getGoogleIntegrationStatus()),
    safe(getPlatformSettings()),
  ]);
  const t = o.totals;
  const cost = Number(BigInt(t.ai_cost_micros_30d) / BigInt(10_000)) / 100;
  const firstName = (user.fullName || user.email).split(/[\s@]/)[0];

  // O mais novo pelo carimbo (a lista vem agrupada por tipo).
  const latest = (backups?.backups ?? []).reduce<(typeof backups & {})["backups"][number] | null>(
    (best, b) => (!best || b.stamp > best.stamp ? b : best),
    null,
  );
  const freePct =
    backups?.disk.total && backups.disk.free ? Math.round((Number(backups.disk.free) / Number(backups.disk.total)) * 100) : null;

  const health: HealthItem[] = [
    {
      label: "Versão",
      detail: pulse.updateAvailable ? "Tem versão nova para instalar" : pulse.currentSha ? "Em dia com o GitHub" : "Sem dado do vigia",
      state: pulse.updateAvailable ? "atencao" : pulse.currentSha ? "ok" : "off",
      href: "/admin/atualizacoes",
    },
    {
      label: "Vigia da VPS",
      detail: pulse.vigia === "ok" ? "Ativo, respondendo a cada minuto" : pulse.vigia === "sem_sinal" ? "Sem sinal há alguns minutos" : "Não instalado nesta máquina",
      state: pulse.vigia === "ok" ? "ok" : pulse.vigia === "sem_sinal" ? "atencao" : "off",
      href: "/admin/atualizacoes",
    },
    {
      label: "Backups",
      detail: latest
        ? `Último em ${formatDateTime(latest.takenAt, TZ)}${freePct !== null ? ` · ${freePct}% do disco livre` : ""}`
        : "Nenhum backup medido ainda",
      state: pulse.diskLow ? "atencao" : latest ? "ok" : "off",
      href: "/admin/backups",
    },
    {
      label: "Google Agenda",
      detail: google?.unreadable
        ? "Segredo salvo não abre: cole de novo"
        : google?.source === "tela"
          ? "Configurado pela tela"
          : google?.source === "env"
            ? "Configurado pelo .env"
            : "Não configurado",
      state: google?.unreadable ? "atencao" : google?.source ? "ok" : "off",
      href: "/admin/integracoes",
    },
    {
      label: "Cadastro",
      detail: settings
        ? `${settings.signup_enabled ? "Aberto a qualquer pessoa" : "Só com convite"} · ${settings.org_creation_open ? "empresas livres" : "empresa só pelo admin"}`
        : "Sem dado",
      state: settings ? "ok" : "off",
      href: "/admin/configuracoes",
    },
  ];
  const attention = health.filter((h) => h.state === "atencao").length;

  return (
    <>
      <PageHeader icon="adminHome" eyebrow="Painel" title="Visão geral" description="Tudo o que acontece na instalação, num lugar só." />

      <section
        aria-label="Resumo"
        className="from-primary to-chart-2 text-primary-foreground shadow-card relative overflow-hidden rounded-2xl bg-linear-to-br p-6 sm:p-8"
      >
        <div aria-hidden className="bg-dots absolute inset-0 opacity-25 [mask-image:linear-gradient(to_left,black,transparent_70%)]" />
        <div aria-hidden className="bg-highlight/25 absolute -top-24 -right-16 size-72 rounded-full blur-3xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-xl">
            <p className="text-highlight text-xs font-semibold tracking-[0.14em] uppercase">Console da plataforma</p>
            <p className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
              {greeting(now)}, {firstName}.
            </p>
            <p className="text-primary-foreground/80 mt-1.5 text-sm text-pretty">
              {NUM.format(t.active_orgs)} {t.active_orgs === 1 ? "empresa ativa" : "empresas ativas"},{" "}
              {NUM.format(t.messages_30d)} mensagens e {NUM.format(t.ai_runs_30d)} respostas da IA nos últimos 30 dias.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs font-medium">
            <Link
              href="/admin/atualizacoes"
              className="bg-primary-foreground/10 ring-primary-foreground/20 hover:bg-primary-foreground/15 focus-visible:ring-highlight inline-flex items-center gap-2 rounded-full px-3 py-1.5 ring-1 backdrop-blur transition-colors focus-visible:ring-2 focus-visible:outline-none"
            >
              <span aria-hidden className={`size-2 rounded-full ${pulse.vigia === "ok" ? "bg-highlight" : "bg-amber-300"}`} />
              {pulse.updateAvailable ? "Versão nova disponível" : pulse.currentSha ? `Versão ${pulse.currentSha.slice(0, 7)}` : "Versão sem dado"}
            </Link>
            <span className="bg-primary-foreground/10 ring-primary-foreground/20 inline-flex items-center gap-2 rounded-full px-3 py-1.5 ring-1 backdrop-blur">
              <span aria-hidden className={`size-2 rounded-full ${attention ? "bg-amber-300" : "bg-highlight"}`} />
              {attention ? `${attention} ${attention === 1 ? "ponto pede" : "pontos pedem"} atenção` : "Nada pede atenção"}
            </span>
          </div>
        </div>
      </section>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Organizações"
          value={NUM.format(t.orgs)}
          hint={`${NUM.format(t.active_orgs)} ativas · +${NUM.format(t.new_orgs)} em 30 dias`}
          icon={Building2Icon}
          tone="primary"
          href="/admin/organizacoes"
        />
        <StatCard
          label="Usuários"
          value={NUM.format(t.users)}
          hint={`${NUM.format(t.members)} vínculos · +${NUM.format(t.new_users)} em 30 dias`}
          icon={UsersIcon}
          tone="lime"
          href="/admin/usuarios"
        />
        <StatCard
          label="Números de WhatsApp"
          value={NUM.format(t.channels)}
          hint={`${NUM.format(t.channels_on)} conectados agora`}
          icon={SmartphoneIcon}
          tone="neutral"
        />
        <StatCard label="Conversas abertas" value={NUM.format(t.open_conversations)} hint="em todas as empresas" icon={MessagesSquareIcon} tone="neutral" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Mensagens por dia</CardTitle>
            <CardDescription>Enviadas e recebidas nos últimos 30 dias, somando todas as empresas.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-5">
            <ActivityChart data={o.daily} />
            <dl className="divide-border grid grid-cols-3 divide-x rounded-xl border text-center">
              <div className="p-3">
                <dt className="text-muted-foreground text-xs">Mensagens</dt>
                <dd className="text-lg font-semibold tabular-nums">{NUM.format(t.messages_30d)}</dd>
              </div>
              <div className="p-3">
                <dt className="text-muted-foreground flex items-center justify-center gap-1 text-xs">
                  <BotIcon aria-hidden className="size-3.5" /> Respostas da IA
                </dt>
                <dd className="text-lg font-semibold tabular-nums">{NUM.format(t.ai_runs_30d)}</dd>
              </div>
              <div className="p-3">
                <dt className="text-muted-foreground text-xs">Custo da IA</dt>
                <dd className="text-lg font-semibold tabular-nums">{USD.format(cost)}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Saúde do sistema</CardTitle>
            <CardDescription>
              {backups?.disk.free ? `${formatBytes(Number(backups.disk.free))} livres no disco.` : "O que a VPS informou por último."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1">
              {health.map((h) => {
                const { Icon, className, sr } = HEALTH_ICON[h.state];
                return (
                  <li key={h.label}>
                    <Link
                      href={h.href}
                      className="hover:bg-muted/70 focus-visible:ring-ring group -mx-2 flex items-start gap-3 rounded-lg px-2 py-2 transition-colors focus-visible:ring-2 focus-visible:outline-none"
                    >
                      <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${className}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">
                          {h.label} <span className="sr-only">({sr})</span>
                        </span>
                        <span className="text-muted-foreground block text-xs">{h.detail}</span>
                      </span>
                      <ArrowRightIcon aria-hidden className="text-muted-foreground mt-0.5 size-3.5 opacity-0 transition-opacity group-hover:opacity-100" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div className="grid gap-1.5">
            <CardTitle>Organizações recentes</CardTitle>
            <CardDescription>As cinco últimas empresas criadas na instalação.</CardDescription>
          </div>
          <Link href="/admin/organizacoes" className="text-primary inline-flex items-center gap-1 text-sm font-medium hover:underline">
            Ver todas <ArrowRightIcon aria-hidden className="size-3.5" />
          </Link>
        </CardHeader>
        <CardContent>
          {o.recent.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nenhuma empresa criada ainda.</p>
          ) : (
            <ul className="divide-border divide-y">
              {o.recent.map((org) => (
                <li key={org.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                  <Initials name={org.name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{org.name}</p>
                    <p className="text-muted-foreground truncate text-xs">
                      {org.slug} · {NUM.format(org.members)} {org.members === 1 ? "pessoa" : "pessoas"} · criada em {formatDateTime(org.created_at, TZ)}
                    </p>
                  </div>
                  <Badge variant={org.status === "active" ? "success" : "warning"}>{org.status === "active" ? "Ativa" : "Suspensa"}</Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}
