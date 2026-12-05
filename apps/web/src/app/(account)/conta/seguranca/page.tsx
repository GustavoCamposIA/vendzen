import { PageHeader } from "@/components/app-shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getMfaState, requireUser } from "@/server/session";
import { countRecoveryCodes, listTrustedDevices } from "@/server/services/mfa";
import { revokeDeviceAction } from "../../actions";
import { MfaEnroll } from "./mfa-enroll";
import { MfaManage } from "./mfa-manage";

export const metadata = { title: "Segurança" };

const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ mfa?: string; recuperado?: string }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const [mfa, codesLeft, devices] = await Promise.all([getMfaState(), countRecoveryCodes(user.id), listTrustedDevices(user.id)]);

  return (
    <div className="grid gap-6">
      <PageHeader title="Segurança" description="Verificação em duas etapas, códigos de recuperação e aparelhos confiáveis." icon="lgpd" eyebrow="Conta" />

      {sp.mfa === "obrigatorio" && !mfa.hasFactor ? (
        <Alert>
          <AlertTitle>Verificação em duas etapas obrigatória</AlertTitle>
          <AlertDescription>Sua organização exige um aplicativo autenticador para continuar. Cadastre abaixo.</AlertDescription>
        </Alert>
      ) : null}
      {sp.recuperado ? (
        <Alert>
          <AlertTitle>Autenticador desvinculado</AlertTitle>
          <AlertDescription>Você entrou com um código de recuperação. Cadastre um novo autenticador.</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Verificação em duas etapas {mfa.hasFactor ? <Badge>Ativa</Badge> : <Badge variant="secondary">Desativada</Badge>}
          </CardTitle>
          <CardDescription>
            Código de 6 dígitos de um aplicativo como Google Authenticator, Microsoft Authenticator ou 1Password.
          </CardDescription>
        </CardHeader>
        <CardContent>{mfa.hasFactor ? <MfaManage codesLeft={codesLeft} /> : <MfaEnroll />}</CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Dispositivos confiáveis</CardTitle>
          <CardDescription>Não pedem o código por 30 dias. Revogue se perder um aparelho.</CardDescription>
        </CardHeader>
        <CardContent>
          {devices.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nenhum dispositivo confiável.</p>
          ) : (
            <ul className="divide-y">
              {devices.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate">{d.label}</span>
                    <span className="text-muted-foreground">
                      desde {fmt.format(new Date(d.created_at))} · expira {fmt.format(new Date(d.expires_at))}
                    </span>
                  </span>
                  <form action={revokeDeviceAction}>
                    <input type="hidden" name="device_id" value={d.id} />
                    <Button size="sm" variant="outline" type="submit">
                      Revogar
                    </Button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
