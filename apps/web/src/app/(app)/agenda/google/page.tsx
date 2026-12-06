import Link from "next/link";
import { ArrowLeftIcon } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActionForm, ConfirmSubmit } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { getGoogleConnection } from "@/server/services/agenda";
import { orgPrefs } from "@/server/services/crm-common";
import { disconnectGoogleAction } from "../actions";

export const metadata = { title: "Google Agenda" };

const ERRORS: Record<string, string> = {
  negado: "Você não autorizou o acesso no Google. Nada foi conectado.",
  expirou: "O pedido de conexão expirou ou veio de outra sessão. Tente de novo.",
  falhou: "O Google não confirmou a conexão. Tente de novo.",
};

export default async function GooglePage({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string; msg?: string }> }) {
  const { ctx, isPlatformAdmin } = await requireOrg("calendar.own");
  const sp = await searchParams;
  const [{ configured, connection }, prefs] = await Promise.all([getGoogleConnection(ctx), orgPrefs(ctx)]);
  const error = sp.erro ? (sp.msg?.slice(0, 300) ?? ERRORS[sp.erro] ?? ERRORS.falhou) : null;

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["calendar"]} />
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/agenda">
            <ArrowLeftIcon /> Agenda
          </Link>
        </Button>
      </div>
      <PageHeader
        title="Google Agenda"
        description="Conecte a sua conta Google para o Vendzen não oferecer horários em que você já está ocupado e criar cada reunião no seu Google Agenda com o link do Meet."
      />
      {sp.ok ? (
        <Alert>
          <AlertDescription>Conta Google conectada.</AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {!configured ? (
        <Alert>
          <AlertTitle>O Google ainda não está ligado no Vendzen</AlertTitle>
          <AlertDescription className="grid gap-3">
            <p>
              Até lá, a agenda funciona com os seus horários do Vendzen, mas sem o Meet e sem ler o seu Google Agenda.
              {isPlatformAdmin
                ? " Como administrador da plataforma, você liga em poucos passos, direto pela tela."
                : " Peça ao administrador da plataforma para ligar o Google."}
            </p>
            {isPlatformAdmin ? (
              <div>
                <Button asChild size="sm">
                  <Link href="/admin/integracoes">Configurar o Google</Link>
                </Button>
              </div>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            Sua conta
            {connection ? (
              <Badge variant={connection.status === "ativa" ? "default" : "destructive"}>{connection.status === "ativa" ? "Conectada" : "Precisa conectar de novo"}</Badge>
            ) : (
              <Badge variant="secondary">Não conectada</Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          {connection ? (
            <>
              <p>
                <span className="text-muted-foreground">Conta: </span>
                {connection.account_email}
              </p>
              <p className="text-muted-foreground">
                Conectada em {formatDateTime(connection.created_at, prefs.timezone)}
                {connection.last_checked_at ? ` · último uso ${formatDateTime(connection.last_checked_at, prefs.timezone)}` : ""}
              </p>
              {connection.last_error ? <p className="text-destructive">{connection.last_error}</p> : null}
              <p className="text-muted-foreground">Os eventos vão para a agenda principal da conta, e ela conta como “ocupado”.</p>
            </>
          ) : (
            <p className="text-muted-foreground">
              Ao conectar, o Google pede para o Vendzen ver quando você está ocupado e criar eventos. Ele não lê o conteúdo dos seus outros eventos.
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {configured ? (
              <Button asChild size="sm" variant={connection?.status === "ativa" ? "outline" : "default"}>
                {/* Rota (não Link): sai do app para a tela de consentimento do Google. */}
                <a href="/api/agenda/google/connect">{connection ? "Conectar de novo" : "Conectar o Google"}</a>
              </Button>
            ) : null}
            {connection ? (
              <ActionForm action={disconnectGoogleAction} toastErrors>
                <ConfirmSubmit size="sm" variant="ghost" className="text-destructive" message="Desconectar a conta Google? As próximas reuniões ficam sem Meet e sem evento no Google.">
                  Desconectar
                </ConfirmSubmit>
              </ActionForm>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
