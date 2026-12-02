import { getTranslations } from "next-intl/server";
import { StatusPage } from "@/components/status-page";

export const metadata = { title: "Em manutenção" };

/** Página 503: o proxy reverso (Caddy) aponta para cá durante atualizações. */
export default async function Maintenance() {
  const t = await getTranslations("errors");
  return <StatusPage code="503" title={t("unavailableTitle")} body={t("unavailableBody")} />;
}
