import Link from "next/link";
import { ROLE_LABELS } from "@leadify/core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getAuthUser } from "@/server/session";
import { previewInvitation } from "@/server/services/invitations";
import { AcceptInvitationForm } from "./accept-form";

export const metadata = { title: "Convite" };

export default async function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [invite, user] = await Promise.all([previewInvitation(token), getAuthUser()]);

  if (!invite || !invite.valid) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Convite indisponível</CardTitle>
          <CardDescription>Este convite expirou, foi revogado ou já foi usado. Peça um novo a quem convidou você.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const here = `/convite/${token}`;
  const sameEmail = user?.email?.toLowerCase() === invite.email.toLowerCase();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Entrar em {invite.orgName}</CardTitle>
        <CardDescription>
          Convite para <strong>{invite.email}</strong> como {ROLE_LABELS[invite.role]}.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {!user ? (
          <>
            <Button asChild>
              <Link href={`/entrar?next=${encodeURIComponent(here)}`}>Já tenho conta: entrar</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={`/cadastrar?next=${encodeURIComponent(here)}`}>Criar conta com {invite.email}</Link>
            </Button>
          </>
        ) : sameEmail ? (
          <AcceptInvitationForm token={token} />
        ) : (
          <p className="text-sm">
            Você está conectado como <strong>{user.email}</strong>, mas o convite é para <strong>{invite.email}</strong>. Saia e entre
            com o e-mail convidado.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
