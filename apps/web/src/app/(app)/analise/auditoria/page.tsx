import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { requireOrg } from "@/server/session";
import { getOrganization } from "@/server/services/organizations";
import { listAuditLog } from "@/server/services/audit";

export const metadata = { title: "Auditoria" };

const ACTOR_LABEL = {
  user: "Pessoa",
  ai_agent: "IA",
  automation: "Automação",
  api_token: "API token",
  system: "Sistema",
} as const;

const ACTION_LABEL: Record<string, string> = {
  insert: "criou",
  update: "alterou",
  delete: "removeu",
  "contacts.cpf_revealed": "viu o CPF de",
};

const ENTITY_LABEL: Record<string, string> = {
  organizations: "organização",
  organization_members: "membro",
  invitations: "convite",
  api_tokens: "API token",
  users: "usuário",
  contacts: "contato",
  companies: "empresa",
  pipelines: "funil",
  stages: "etapa",
  loss_reasons: "motivo de perda",
  custom_field_defs: "campo personalizado",
  tags: "etiqueta",
  stage_task_plans: "tarefa automática",
  leads: "lead",
  tasks: "tarefa",
};

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ cursor?: string; entity?: string }> }) {
  const { ctx } = await requireOrg("audit.read");
  const sp = await searchParams;
  const [org, page] = await Promise.all([getOrganization(ctx), listAuditLog(ctx, { cursor: sp.cursor, entity: sp.entity, limit: 50 })]);
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium", timeZone: org.timezone });

  return (
    <>
      <PageHeader
        title="Auditoria"
        description="Registro imutável de tudo que mudou nesta organização: quem, quando, o quê. Guardado por 5 anos."
      />
      <Card>
        <CardContent>
          {page.items.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nenhum registro.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Quando</TableHead>
                  <TableHead>Quem</TableHead>
                  <TableHead>O quê</TableHead>
                  <TableHead>Detalhes</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.items.map((e) => (
                  <TableRow key={e.id} className="align-top">
                    <TableCell className="whitespace-nowrap">{fmt.format(new Date(e.occurred_at))}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{ACTOR_LABEL[e.actor_kind]}</Badge> {e.actor_name ?? ""}
                    </TableCell>
                    <TableCell>
                      {ACTION_LABEL[e.action] ?? e.action} {ENTITY_LABEL[e.entity] ?? e.entity}
                    </TableCell>
                    <TableCell className="max-w-md">
                      <details>
                        <summary className="text-muted-foreground cursor-pointer text-xs">ver</summary>
                        <pre className="bg-muted mt-1 max-h-64 overflow-auto rounded p-2 text-xs">{JSON.stringify(e.diff, null, 2)}</pre>
                        {e.request_id ? <p className="text-muted-foreground mt-1 font-mono text-xs">{e.request_id}</p> : null}
                      </details>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <div className="mt-4 flex gap-2">
            {sp.cursor ? (
              <Button asChild variant="outline" size="sm">
                <Link href="/analise/auditoria">Mais recentes</Link>
              </Button>
            ) : null}
            {page.nextCursor ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/analise/auditoria?cursor=${page.nextCursor}`}>Carregar mais antigos</Link>
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </>
  );
}
