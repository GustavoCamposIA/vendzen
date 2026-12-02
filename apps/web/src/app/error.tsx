"use client";

import { useTranslations } from "next-intl";
import { StatusPage } from "@/components/status-page";
import { Button } from "@/components/ui/button";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("errors");
  return (
    <StatusPage code={error.digest ? `500 · ${error.digest}` : "500"} title={t("errorTitle")} body={t("errorBody")} homeLabel={t("goHome")}>
      <Button onClick={reset}>{t("retry")}</Button>
    </StatusPage>
  );
}
