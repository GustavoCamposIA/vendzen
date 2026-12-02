import { redirect } from "next/navigation";
import { safeNext } from "@/lib/action-state";
import { getMfaState, requireUser } from "@/server/session";
import { MfaForms } from "./mfa-forms";

export const metadata = { title: "Verificação em duas etapas" };

/** Desafio TOTP. Quem não tem fator (ou já está verificado) segue direto. */
export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  await requireUser();
  const next = safeNext((await searchParams).next);
  const mfa = await getMfaState();
  if (!mfa.hasFactor || mfa.satisfied) redirect(next);
  return <MfaForms next={next} />;
}
