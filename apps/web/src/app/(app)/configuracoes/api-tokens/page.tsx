import { MCP_TOOLS, ROLE_LABELS, assignableRoles } from "@vendzen/core";
import { env } from "@/lib/env";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { requireOrg } from "@/server/session";
import { listApiTokens } from "@/server/services/api-tokens";
import { revokeApiTokenAction } from "../../actions";
import { CreateTokenForm } from "./create-token-form";

export const metadata = { title: "API tokens" };

const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

export default async function ApiTokensPage() {
  const { ctx } = await requireOrg("api_tokens.manage");
  const tokens = await listApiTokens(ctx);
  const mcpUrl = new URL("/api/mcp", env().APP_URL).toString();

  return (
    <>
      <PageHeader
        title="API tokens"
        description="Para integrar n8n, Zapier ou agentes externos à API /api/v1 e ao servidor MCP. O token age como você, limitado ao papel escolhido."
      />
      <Card>
        <CardHeader>
          <CardTitle>Novo token</CardTitle>
          <CardDescription>
            Use no cabeçalho <code>Authorization: Bearer tok_…</code>. Em criações, envie também <code>Idempotency-Key</code>.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CreateTokenForm roles={assignableRoles(ctx.role).map((r) => ({ value: r, label: ROLE_LABELS[r] }))} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Conectar o Claude e outros agentes (MCP)</CardTitle>
          <CardDescription>
            O servidor MCP dá ao agente {MCP_TOOLS.length} ferramentas (buscar contatos, ver e mover leads, ler conversas, criar
            tarefas, ver a agenda, os resultados…), com as mesmas permissões do token.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            Endereço: <code className="bg-muted rounded px-1.5 py-0.5">{mcpUrl}</code> · transporte HTTP, cabeçalho{" "}
            <code>Authorization: Bearer tok_…</code>.
          </p>
          <p className="text-muted-foreground">No Claude Code, rode no terminal (troque pelo seu token):</p>
          <pre className="bg-muted overflow-x-auto rounded-md p-3 text-xs" tabIndex={0}>
            {`claude mcp add --transport http vendzen ${mcpUrl} --header "Authorization: Bearer tok_…"`}
          </pre>
          <p className="text-muted-foreground">
            Dica: crie um token só para o agente, com o menor papel que resolve (Leitor só consulta) e com validade. Enviar
            mensagem no WhatsApp pelo MCP passa pela mesma fila, anti-ban e STOP da tela.
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Tokens</CardTitle>
        </CardHeader>
        <CardContent>
          {tokens.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nenhum token criado.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nome</TableHead>
                  <TableHead>Prefixo</TableHead>
                  <TableHead>Papel máximo</TableHead>
                  <TableHead>Último uso</TableHead>
                  <TableHead>Expira</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tokens.map((t) => {
                  const active = t.status === "active";
                  return (
                    <TableRow key={t.id}>
                      <TableCell className="font-medium">{t.name}</TableCell>
                      <TableCell>
                        <code>{t.prefix}</code>
                      </TableCell>
                      <TableCell>{ROLE_LABELS[t.max_role]}</TableCell>
                      <TableCell>{t.last_used_at ? fmt.format(new Date(t.last_used_at)) : "nunca"}</TableCell>
                      <TableCell>{t.expires_at ? fmt.format(new Date(t.expires_at)) : "não expira"}</TableCell>
                      <TableCell>
                        {active ? (
                          <Badge variant="secondary">Ativo</Badge>
                        ) : (
                          <Badge variant="outline">{t.status === "revoked" ? "Revogado" : "Expirado"}</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {active ? (
                          <form action={revokeApiTokenAction}>
                            <input type="hidden" name="token_id" value={t.id} />
                            <Button size="sm" variant="destructive" type="submit">
                              Revogar
                            </Button>
                          </form>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
