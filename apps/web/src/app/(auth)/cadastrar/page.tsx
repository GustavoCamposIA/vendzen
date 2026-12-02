import Link from "next/link";
import { safeNext } from "@/lib/action-state";
import { SignUpForm } from "./sign-up-form";

export const metadata = { title: "Criar conta" };

export default async function SignUpPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const target = safeNext(next, "/criar-organizacao");
  return (
    <div className="grid gap-4">
      <SignUpForm next={target} />
      <p className="text-muted-foreground text-center text-sm">
        Já tem conta?{" "}
        <Link className="text-foreground underline underline-offset-4" href={`/entrar?next=${encodeURIComponent(target)}`}>
          Entrar
        </Link>
      </p>
    </div>
  );
}
