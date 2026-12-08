import { AlertTriangleIcon, CheckCircle2Icon, ExternalLinkIcon, InfoIcon } from "lucide-react";
import { GOOGLE_SCOPES } from "@vendzen/channels";
import { PageHeader } from "@/components/app-shell/page-header";
import { CopyButton } from "@/components/automations/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/datetime";
import { requirePlatformAdmin } from "@/server/session";
import { getGoogleIntegrationStatus } from "@/server/services/platform-integrations";
import { GoogleIntegrationForm, RecheckGoogleButton, RemoveGoogleButton } from "./google-forms";

export const metadata = { title: "Integrações" };

/** A área da plataforma não tem fuso de empresa: horário de Brasília. */
const TZ = "America/Sao_Paulo";

/** Passos no Google Cloud (endereços fixos do console; nada vem do usuário). */
const STEPS: { title: string; href: string; detail: React.ReactNode }[] = [
  {
    title: "Crie um projeto no Google Cloud",
    href: "https://console.cloud.google.com/projectcreate",
    detail: "Entre com a conta Google da empresa e dê um nome, como “Vendzen”.",
  },
  {
    title: "Ative a Google Calendar API",
    href: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com",
    detail: "Com o projeto novo selecionado no topo, clique em Ativar.",
  },
  {
    title: "Configure a tela de consentimento",
    href: "https://console.cloud.google.com/auth/overview",
    detail: (
      <>
        Público <strong>Externo</strong>, nome do app, e-mail de suporte e o domínio do Vendzen. Depois, em <strong>Público</strong>,
        clique em <strong>Publicar app</strong>: em &ldquo;Teste&rdquo; o Google derruba as conexões a cada 7 dias.
      </>
    ),
  },
  {
    title: "Libere os acessos da agenda",
    href: "https://console.cloud.google.com/auth/scopes",
    detail: (
      <>
        Em <strong>Acesso a dados</strong>, adicione os escopos abaixo e salve.
      </>
    ),
  },
  {
    title: "Crie o ID do cliente OAuth",
    href: "https://console.cloud.google.com/auth/clients/create",
    detail: (
      <>
        Tipo <strong>Aplicativo da Web</strong>. Em <strong>URIs de redirecionamento autorizados</strong>, cole o endereço de volta
        abaixo. Ao criar, o Google mostra o ID e a chave secreta: cole os dois no formulário desta página.
      </>
    ),
  },
];

export default async function AdminIntegrations() {
  await requirePlatformAdmin();
  const g = await getGoogleIntegrationStatus();
  const fromScreen = g.source === "tela" || g.unreadable;

  return (
    <>
      <PageHeader
        icon="plug"
        eyebrow="Sistema"
        title="Integrações"
        description="Serviços externos que valem para a instalação toda. O que você salvar aqui vale na hora, sem mexer no servidor."
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            Google Agenda e Meet
            {g.source === "tela" && !g.unreadable ? (
              <Badge variant="success">Configurado</Badge>
            ) : g.source === "env" ? (
              <Badge variant="secondary">Configurado no servidor</Badge>
            ) : (
              <Badge variant="outline">Não configurado</Badge>
            )}
          </CardTitle>
          <CardDescription>
            Com o Google ligado, cada pessoa conecta a própria conta em Agenda → Google Agenda: o Vendzen não oferece horários em que ela
            está ocupada e cria cada reunião no Google Agenda dela, com o link do Meet.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm">
          {g.unreadable ? (
            <Alert variant="destructive">
              <AlertTriangleIcon aria-hidden />
              <AlertTitle>Não deu para ler a chave secreta salva</AlertTitle>
              <AlertDescription>
                A chave de cifragem da instalação mudou depois que ela foi salva. Cole o ID e a chave secreta de novo no formulário abaixo.
              </AlertDescription>
            </Alert>
          ) : null}

          {fromScreen && g.clientId ? (
            <div className="grid gap-2 rounded-md border p-3">
              <p>
                <span className="text-muted-foreground">ID do cliente: </span>
                <code className="font-mono text-xs break-all">{g.clientId}</code>
              </p>
              {g.secretLast4 ? (
                <p>
                  <span className="text-muted-foreground">Chave secreta: </span>
                  <code className="font-mono text-xs">••••{g.secretLast4}</code>
                </p>
              ) : null}
              <p className="text-muted-foreground">
                {g.checkedAt ? (
                  <>
                    <CheckCircle2Icon className="mr-1 inline size-4 align-text-bottom" aria-hidden />O Google reconheceu em {formatDateTime(g.checkedAt, TZ)}.
                  </>
                ) : (
                  "Ainda não deu para testar com o Google."
                )}
                {g.configuredBy && g.updatedAt ? ` Salvo por ${g.configuredBy} em ${formatDateTime(g.updatedAt, TZ)}.` : null}
              </p>
              <div className="flex flex-wrap gap-2">
                <RecheckGoogleButton />
                <RemoveGoogleButton />
              </div>
            </div>
          ) : null}

          {g.source === "env" && !g.unreadable ? (
            <Alert>
              <InfoIcon aria-hidden />
              <AlertTitle>O Google já está ligado pelo arquivo de configuração do servidor</AlertTitle>
              <AlertDescription>
                Está valendo o ID <code className="font-mono text-xs break-all">{g.clientId}</code>. Se você salvar uma credencial aqui, ela passa
                a valer no lugar da do servidor.
              </AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{fromScreen ? "Trocar a credencial" : "Como ligar o Google (uns 10 minutos)"}</CardTitle>
          <CardDescription>
            O Google exige que a própria empresa crie o app no Google Cloud, com a conta Google dela. Siga os passos e cole o resultado aqui.
            {fromScreen ? " Trocar por outro ID faz cada pessoa conectar a conta Google de novo." : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 text-sm">
          <ol className="grid gap-4">
            {STEPS.map((s, i) => (
              <li key={s.href} className="flex gap-3">
                <span className="bg-muted flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums" aria-hidden>
                  {i + 1}
                </span>
                <div className="grid gap-1">
                  <a href={s.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium underline underline-offset-4">
                    {s.title}
                    <ExternalLinkIcon className="size-3.5" aria-hidden />
                    <span className="sr-only">(abre em outra aba)</span>
                  </a>
                  <p className="text-muted-foreground">{s.detail}</p>
                </div>
              </li>
            ))}
          </ol>

          <div className="grid gap-2">
            <p className="font-medium">Escopos</p>
            <ul className="grid gap-1">
              {GOOGLE_SCOPES.filter((s) => s.startsWith("https://")).map((s) => (
                <li key={s}>
                  <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs break-all">{s}</code>
                </li>
              ))}
            </ul>
          </div>

          <div className="grid gap-2">
            <p className="font-medium">Endereço de volta (URI de redirecionamento)</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="bg-muted rounded px-2 py-1 font-mono text-xs break-all" data-testid="google-redirect-uri">
                {g.redirectUri}
              </code>
              <CopyButton value={g.redirectUri} done="Endereço copiado." />
            </div>
            <p className="text-muted-foreground text-xs">Cole exatamente assim no Google, sem barra no final.</p>
          </div>

          <GoogleIntegrationForm clientId={fromScreen ? g.clientId : null} replacing={fromScreen} />
        </CardContent>
      </Card>
    </>
  );
}
