# ADR 0015 — Identidade visual "Sálvia e lima"

- Status: aceito (2026-12-03), durante a Fase 3b.

## Contexto
O app usava o tema neutro padrão do shadcn (preto, branco e cinza). O dono pediu mais cor e personalidade, num tema claro. Geramos protótipos com IA (`docs/design/ui/`) e três direções de cor (`docs/design/ui/variacoes/`). O dono escolheu a **B, Sálvia e lima**, aplicada às 12 telas em `docs/design/ui/v2/`.

## Decisão
1. **Cores em tokens CSS** (`apps/web/src/app/globals.css`), sem cor fixa espalhada pelos componentes:
   - fundo verde-claro `#edf5ef`, cartões brancos com borda `#d3e3d9` e sombra leve esverdeada;
   - primário verde-floresta `#0b4f3f` (botões, links fortes);
   - destaque lima `#b9f27c`, exposto como `bg-highlight` / `text-highlight-foreground` (item ativo do menu, contadores de não lidas);
   - balão das mensagens enviadas em `bg-bubble-out` (`#e3f7d4`);
   - barra lateral verde-floresta, com o item ativo em lima.
2. **Fonte Inter** no lugar da Geist (mono continua Geist Mono).
3. **Tela de entrada** em duas colunas: painel da marca (título, benefícios, folhas) à esquerda nas telas largas e o formulário à direita.
4. **Contraste AA obrigatório.** Os pares foram escolhidos para texto ≥ 4,5:1 (por exemplo `muted-foreground` sobre o fundo ≈ 6:1, rótulos da barra lateral a 70% ≈ 4,9:1), e o axe passa nas telas principais. Dentro da barra lateral, use `text-sidebar-foreground/70` no lugar de `text-muted-foreground`, que não tem contraste sobre o verde-escuro.

## Consequências
- Os protótipos são referência visual; o texto deles tem erros da IA e não vale como cópia.
- Trocar a marca no futuro é mexer nos tokens, não nas telas.
- O tema escuro (`.dark`) segue o padrão do shadcn e não foi redesenhado.
