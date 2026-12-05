"use client";

import Link from "next/link";

/** Abre o aviso: marca como lido e segue o link (o sino e a lista atualizam pelo sinal). */
export function OpenNotification({ id, href, read, children }: { id: string; href: string | null; read: boolean; children: React.ReactNode }) {
  const mark = () => {
    if (read) return;
    void fetch("/api/v1/notifications/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [id] }),
      keepalive: true,
    }).catch(() => null);
  };
  if (!href) {
    return (
      <button type="button" onClick={mark} className="w-full text-left">
        {children}
      </button>
    );
  }
  return (
    <Link href={href} onClick={mark} className="block">
      {children}
    </Link>
  );
}
