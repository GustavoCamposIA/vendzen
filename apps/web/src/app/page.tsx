import { redirect } from "next/navigation";

/** Raiz: vai para o app (o proxy manda para /entrar quem não está logado). */
export default function Root() {
  redirect("/inicio");
}
