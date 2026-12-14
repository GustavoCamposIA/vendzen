import { assignableRoles, can, ROLE_LABELS } from "@vendzen/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { requireOrg } from "@/server/session";
import { listInvitations } from "@/server/services/invitations";
import { listMembers } from "@/server/services/members";
import { revokeInvitationAction } from "../../actions";
import { InviteForm } from "./invite-form";
import { MemberActions } from "./member-actions";

export const metadata = { title: "Equipe" };

const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" });

const INVITE_STATUS = {
  pending: { label: "Pendente", variant: "default" },
  accepted: { label: "Aceito", variant: "secondary" },
  revoked: { label: "Revogado", variant: "outline" },
  expired: { label: "Expirado", variant: "outline" },
} as const;

export default async function TeamPage() {
  const { ctx } = await requireOrg("members.read");
  const canInvite = can(ctx.role, "invitations.create");
  const canManage = can(ctx.role, "members.update");
  const [members, invitations] = await Promise.all([
    listMembers(ctx),
    canInvite ? listInvitations(ctx) : Promise.resolve([]),
  ]);

  return (
    <>
      <PageHeader title="Equipe" description="Quem trabalha nesta organização e com qual papel." />

      {canInvite ? (
        <Card>
          <CardHeader>
            <CardTitle>Convidar pessoa</CardTitle>
            <CardDescription>A pessoa recebe um e-mail; você também pode copiar o link e mandar por outro canal.</CardDescription>
          </CardHeader>
          <CardContent>
            <InviteForm roles={assignableRoles(ctx.role).map((r) => ({ value: r, label: ROLE_LABELS[r] }))} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Membros ({members.length})</CardTitle>
          <CardDescription>
            Leitor só visualiza · Atendente atende o que é seu · Gerente vê tudo e convida · Administrador configura a organização.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nome</TableHead>
                <TableHead>E-mail</TableHead>
                <TableHead>Papel</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((m) => (
                <TableRow key={m.id}>
                  <TableCell className="font-medium">
                    {m.full_name || "—"} {m.user_id === ctx.userId ? <Badge variant="outline">você</Badge> : null}{" "}
                    {m.agency ? (
                      <Badge variant="info" title="Pessoa da agência que cuida do sistema">
                        Agência
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell>{m.email}</TableCell>
                  <TableCell>{ROLE_LABELS[m.role]}</TableCell>
                  <TableCell>
                    {m.status === "active" ? <Badge variant="secondary">Ativo</Badge> : <Badge variant="outline">Desativado</Badge>}
                  </TableCell>
                  <TableCell className="text-right">
                    <MemberActions
                      memberId={m.id}
                      role={m.role}
                      status={m.status}
                      isSelf={m.user_id === ctx.userId}
                      canManage={canManage}
                      roles={assignableRoles(ctx.role).map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {canInvite ? (
        <Card>
          <CardHeader>
            <CardTitle>Convites</CardTitle>
            <CardDescription>Convites valem 7 dias.</CardDescription>
          </CardHeader>
          <CardContent>
            {invitations.length === 0 ? (
              <p className="text-muted-foreground text-sm">Nenhum convite enviado.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>E-mail</TableHead>
                    <TableHead>Papel</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Enviado</TableHead>
                    <TableHead className="text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {invitations.map((i) => (
                    <TableRow key={i.id}>
                      <TableCell>{i.email}</TableCell>
                      <TableCell>{ROLE_LABELS[i.role]}</TableCell>
                      <TableCell>
                        <Badge variant={INVITE_STATUS[i.status].variant}>{INVITE_STATUS[i.status].label}</Badge>
                      </TableCell>
                      <TableCell>
                        {fmt.format(new Date(i.created_at))}
                        {i.invited_by_name ? ` · ${i.invited_by_name}` : ""}
                      </TableCell>
                      <TableCell className="text-right">
                        {i.status === "pending" ? (
                          <form action={revokeInvitationAction}>
                            <input type="hidden" name="invitation_id" value={i.id} />
                            <Button size="sm" variant="outline" type="submit">
                              Revogar
                            </Button>
                          </form>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
