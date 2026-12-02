import { generateKeyBetween } from "fractional-indexing";

/**
 * Posição entre dois cards do kanban (fractional indexing, ordem byte a byte —
 * a coluna `leads.rank` usa collation "C").
 * `prev` = card que fica acima; `next` = card que fica abaixo. null = ponta da coluna.
 *
 * Dois cards criados ao mesmo tempo podem ganhar o mesmo rank (empate é desfeito por id).
 * Se pedirem para inserir entre ranks iguais/invertidos, cai para "logo depois de prev"
 * em vez de lançar erro.
 */
export function rankBetween(prev: string | null | undefined, next: string | null | undefined): string {
  const a = prev ?? null;
  const b = next ?? null;
  if (a !== null && b !== null && a >= b) return generateKeyBetween(a, null);
  return generateKeyBetween(a, b);
}

/** Rank para um card novo no topo da coluna. */
export function rankForTop(firstRank: string | null | undefined): string {
  return rankBetween(null, firstRank ?? null);
}
