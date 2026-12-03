"use client";

/** Último recurso: o layout raiz falhou. Sem providers, texto fixo em pt-BR. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="pt-BR">
      <body style={{ fontFamily: "system-ui, sans-serif", display: "grid", placeItems: "center", minHeight: "100vh" }}>
        <main style={{ maxWidth: 420, textAlign: "center" }}>
          <p style={{ color: "#666", fontFamily: "monospace" }}>500{error.digest ? ` · ${error.digest}` : ""}</p>
          <h1>Algo deu errado</h1>
          <p>Tivemos um problema ao carregar o Vendzen. Tente de novo em instantes.</p>
          <button onClick={reset} style={{ padding: "8px 16px", cursor: "pointer" }}>
            Tentar de novo
          </button>
        </main>
      </body>
    </html>
  );
}
