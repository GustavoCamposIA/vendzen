import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuthUser } from "@/server/session";
import { safeNext } from "@/lib/action-state";
import { SignInForm } from "./sign-in-form";

export const metadata = { title: "Entrar" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const target = safeNext(next);
  if (await getAuthUser()) redirect(`/mfa?next=${encodeURIComponent(target)}`);
  return (
    <div className="grid gap-4">
      <SignInForm next={target} />
      <p className="text-muted-foreground text-center text-sm">
        Não tem conta?{" "}
        <Link className="text-foreground underline underline-offset-4" href={`/cadastrar?next=${encodeURIComponent(target)}`}>
          Cadastre-se
        </Link>
      </p>
    </div>
  );
}
