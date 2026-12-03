import Link from "next/link";
import { PlusIcon } from "lucide-react";
import { AVAILABILITY_LABELS } from "@leadify/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, Field, FormDialog, SELECT_CLASS, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { listAttendants, listSectors } from "@/server/services/sectors";
import {
  addSectorMemberAction,
  archiveSectorAction,
  createSectorAction,
  removeSectorMemberAction,
  setCapacityAction,
  toggleSupervisorAction,
  updateSectorAction,
} from "./actions";

export const metadata = { title: "Setores e distribuição" };

const ROLE_LABELS: Record<string, string> = { admin: "Administrador", manager: "Gerente", agent: "Atendente" };
const STATUS_TONE: Record<string, string> = {
  online: "bg-emerald-500",
  away: "bg-amber-500",
  offline: "bg-muted-foreground/50",
};

function RoundRobinField({ defaultChecked = true }: { defaultChecked?: boolean }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name="round_robin" defaultChecked={defaultChecked} className="mt-0.5 size-4" />
      <span>
        Distribuir automaticamente (rodízio)
        <span className="text-muted-foreground block text-xs">
          Conversas novas sem responsável vão para quem está Disponível, com menos conversas abertas e abaixo da capacidade.
        </span>
      </span>
    </label>
  );
}

export default async function SectorsPage() {
  const { ctx } = await requireOrg("sectors.manage");
  const [sectors, attendants] = await Promise.all([listSectors(ctx), listAttendants(ctx)]);

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["availability", "conversation"]} />
      <PageHeader
        title="Setores e distribuição"
        description="Setores organizam a fila: o atendente vê as conversas do próprio setor e o supervisor vê o setor inteiro. A conexão de WhatsApp define o setor de entrada."
        actions={
          <FormDialog
            action={createSectorAction}
            title="Novo setor"
            trigger={
              <>
                <PlusIcon /> Novo setor
              </>
            }
            triggerSize="sm"
            submitLabel="Criar"
          >
            <Field label="Nome" name="name" required maxLength={60} placeholder="Ex.: Comercial" />
            <RoundRobinField />
          </FormDialog>
        }
      />

      {sectors.length === 0 ? (
        <EmptyState title="Nenhum setor">
          Sem setores, todas as conversas sem responsável ficam numa fila única, visível para todos os atendentes.
        </EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {sectors.map((s) => {
            const memberIds = new Set(s.members.map((m) => m.user_id));
            const candidates = attendants.filter((a) => !memberIds.has(a.user_id));
            return (
              <Card key={s.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>{s.name}</CardTitle>
                    <Badge variant={s.round_robin ? "secondary" : "outline"}>{s.round_robin ? "Rodízio ligado" : "Distribuição manual"}</Badge>
                  </div>
                  <CardDescription>
                    {s.members.length === 1 ? "1 membro" : `${s.members.length} membros`}
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4">
                  {s.members.length ? (
                    <ul className="grid gap-1" aria-label={`Membros de ${s.name}`}>
                      {s.members.map((m) => (
                        <li key={m.user_id} className="flex flex-wrap items-center gap-2 text-sm">
                          <span className="min-w-0 flex-[1_1_9rem] truncate">{m.name}</span>
                          {m.is_supervisor ? <Badge variant="outline">Supervisor</Badge> : null}
                          <ActionForm action={toggleSupervisorAction} toastErrors>
                            <input type="hidden" name="sector_id" value={s.id} />
                            <input type="hidden" name="user_id" value={m.user_id} />
                            <input type="hidden" name="is_supervisor" value={m.is_supervisor ? "false" : "true"} />
                            <SubmitButton size="sm" variant="ghost" className="h-7">
                              {m.is_supervisor ? "Tirar supervisão" : "Tornar supervisor"}
                            </SubmitButton>
                          </ActionForm>
                          <ActionForm action={removeSectorMemberAction} toastErrors>
                            <input type="hidden" name="sector_id" value={s.id} />
                            <input type="hidden" name="user_id" value={m.user_id} />
                            <ConfirmSubmit size="sm" variant="ghost" className="text-destructive h-7" message={`Tirar ${m.name} de ${s.name}?`}>
                              Remover
                            </ConfirmSubmit>
                          </ActionForm>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground text-sm">Ninguém neste setor ainda.</p>
                  )}

                  {candidates.length ? (
                    <ActionForm action={addSectorMemberAction} toastErrors className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="sector_id" value={s.id} />
                      <select name="user_id" required aria-label={`Pessoa para adicionar a ${s.name}`} className={`${SELECT_CLASS} flex-1`} defaultValue="">
                        <option value="" disabled>
                          Adicionar pessoa…
                        </option>
                        {candidates.map((a) => (
                          <option key={a.user_id} value={a.user_id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                      <label className="flex items-center gap-1 text-sm">
                        <input type="checkbox" name="is_supervisor" className="size-4" /> Supervisor
                      </label>
                      <SubmitButton size="sm" variant="outline">
                        Adicionar
                      </SubmitButton>
                    </ActionForm>
                  ) : null}

                  <div className="flex flex-wrap gap-2 border-t pt-3">
                    <FormDialog action={updateSectorAction} title={`Editar ${s.name}`} trigger="Editar" triggerVariant="outline" triggerSize="sm">
                      <input type="hidden" name="id" value={s.id} />
                      <Field label="Nome" name="name" required maxLength={60} defaultValue={s.name} />
                      <RoundRobinField defaultChecked={s.round_robin} />
                    </FormDialog>
                    <ActionForm action={archiveSectorAction} toastErrors>
                      <input type="hidden" name="id" value={s.id} />
                      <ConfirmSubmit
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        message={`Arquivar ${s.name}? As conversas na fila dele voltam para a fila geral; as que têm responsável continuam com ele.`}
                      >
                        Arquivar
                      </ConfirmSubmit>
                    </ActionForm>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Atendentes</CardTitle>
          <CardDescription>
            Cada pessoa escolhe o próprio status no topo da inbox. A capacidade é o máximo de conversas abertas que o rodízio entrega a ela.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Pessoa</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Abertas</TableHead>
                <TableHead>Capacidade</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {attendants.map((a) => (
                <TableRow key={a.user_id}>
                  <TableCell>
                    <span className="font-medium">{a.name}</span>
                    <span className="text-muted-foreground block text-xs">{ROLE_LABELS[a.role] ?? a.role}</span>
                  </TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5">
                      <span className={`size-2 rounded-full ${STATUS_TONE[a.status] ?? STATUS_TONE.offline}`} aria-hidden />
                      {AVAILABILITY_LABELS[a.status as keyof typeof AVAILABILITY_LABELS] ?? a.status}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{a.open_count}</TableCell>
                  <TableCell>
                    <ActionForm action={setCapacityAction} toastErrors className="flex items-center gap-2">
                      <input type="hidden" name="user_id" value={a.user_id} />
                      <Input
                        name="capacity"
                        type="number"
                        min={1}
                        max={500}
                        defaultValue={a.capacity ?? ""}
                        placeholder="Sem limite"
                        aria-label={`Capacidade de ${a.name}`}
                        className="h-8 w-24"
                      />
                      <SubmitButton size="sm" variant="ghost">
                        Salvar
                      </SubmitButton>
                    </ActionForm>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {attendants.length === 0 ? <p className="text-muted-foreground py-4 text-sm">Nenhum atendente ativo.</p> : null}
          <p className="text-muted-foreground mt-3 text-xs">
            Leitores não aparecem aqui: eles não recebem conversas. <Link href="/configuracoes/equipe" className="underline underline-offset-4">
              Gerenciar equipe
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
