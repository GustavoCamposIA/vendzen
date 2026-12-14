import Link from "next/link";
import { AlertTriangleIcon, ClockIcon, FrownIcon, RadarIcon, SirenIcon } from "lucide-react";
import { can } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { RealtimeRefresh } from "@/components/realtime";
import { StatCard, TableCard } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatChatTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { orgPrefs } from "@/server/services/crm-common";
import { getRadar } from "@/server/services/radar";

export const metadata = { title: "Radar" };

const NUM = new Intl.NumberFormat("pt-BR");

export default async function RadarPage() {
  const { ctx } = await requireOrg("inbox.read");
  const [{ items, sentimentEnabled }, prefs] = await Promise.all([getRadar(ctx), orgPrefs(ctx)]);
  const critical = items.filter((i) => i.signals.some((s) => s.level === "critico")).length;
  const waiting = items.filter((i) => i.signals.some((s) => s.kind === "esperando" || s.kind === "pediu_humano")).length;
  const negative = items.filter((i) => i.signals.some((s) => s.kind === "sentimento")).length;

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["conversation", "message"]} />
      <PageHeader
        title="Radar"
        description="Conversas em risco agora: cliente esperando resposta de gente, pedido de atendimento humano sem ninguém pegar e conversas com tom negativo. As mais críticas primeiro."
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="No radar" value={NUM.format(items.length)} hint="conversas abertas que pedem atenção" icon={RadarIcon} tone="primary" />
        <StatCard label="Críticas" value={NUM.format(critical)} hint="esperando há 1 h, humano pedido há 10 min ou cliente irritado" icon={SirenIcon} tone={critical ? "danger" : "neutral"} />
        <StatCard label="Esperando resposta" value={NUM.format(waiting)} hint="há 15 min ou mais, numa conversa com gente" icon={ClockIcon} tone={waiting ? "warning" : "neutral"} />
        <StatCard
          label="Tom negativo"
          value={sentimentEnabled ? NUM.format(negative) : "—"}
          hint={sentimentEnabled ? "nas últimas 48 h" : "leitura de sentimento desligada"}
          icon={FrownIcon}
        />
      </div>

      {!sentimentEnabled ? (
        <p className="text-muted-foreground text-sm">
          A leitura de sentimento está desligada: o radar mostra só espera e pedidos de humano.
          {can(ctx.role, "ai.credentials") ? (
            <>
              {" "}
              Ligue em{" "}
              <Link className="underline" href="/configuracoes/ia">
                Configurações → IA
              </Link>{" "}
              (cada leitura é uma chamada curta à IA da empresa).
            </>
          ) : (
            " Um admin pode ligar em Configurações → IA."
          )}
        </p>
      ) : null}

      {items.length === 0 ? (
        <EmptyState title="Nenhuma conversa em risco agora" icon={RadarIcon}>
          Quando um cliente esperar resposta, pedir uma pessoa ou mostrar irritação, a conversa aparece aqui.
        </EmptyState>
      ) : (
        <TableCard>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Contato</TableHead>
                <TableHead>Por quê</TableHead>
                <TableHead>Com quem está</TableHead>
                <TableHead>Última mensagem</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((i) => (
                <TableRow key={i.id}>
                  <TableCell className="align-top">
                    <Link className="font-medium underline-offset-4 hover:underline" href={`/atendimento/${i.id}`}>
                      {i.contactName}
                    </Link>
                    <div className="text-muted-foreground text-xs">{i.channelName}</div>
                  </TableCell>
                  <TableCell className="align-top">
                    <ul className="flex flex-wrap gap-1" aria-label="Sinais">
                      {i.signals.map((s) => (
                        <li key={s.kind}>
                          <Badge variant={s.level === "critico" ? "destructive" : "warning"}>
                            {s.level === "critico" ? <SirenIcon aria-hidden /> : <AlertTriangleIcon aria-hidden />}
                            {s.label}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                    {i.sentimentReason && i.signals.some((s) => s.kind === "sentimento") ? (
                      <div className="text-muted-foreground mt-1 text-xs">{i.sentimentReason}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="align-top text-sm">
                    {i.assignee ?? "Sem responsável"}
                    {i.assigneeKind === "ai_agent" ? <span className="text-muted-foreground"> (IA)</span> : null}
                    {i.sectorName ? <div className="text-muted-foreground text-xs">{i.sectorName}</div> : null}
                  </TableCell>
                  <TableCell className="text-muted-foreground max-w-80 align-top text-sm">
                    <div className="line-clamp-2">{i.lastMessagePreview ?? "—"}</div>
                    {i.lastMessageAt ? <div className="text-xs">{formatChatTime(i.lastMessageAt, prefs.timezone)}</div> : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableCard>
      )}
    </div>
  );
}
