# Como contribuir

Obrigado pelo interesse. O Vendzen é escrito e documentado em **português do Brasil**: código,
mensagens de commit, issues e documentação.

## Antes de começar

- Leia o [CLAUDE.md](CLAUDE.md): ele tem as regras que não se negociam (multi-tenancy com RLS,
  autorização, dinheiro em centavos, LGPD, filas). Vale para pessoas e para agentes de IA.
- Para rodar e testar localmente: [docs/desenvolvimento.md](docs/desenvolvimento.md).
- Mudança grande ou de comportamento? Abra uma issue antes para conversar.

## Pull requests

- Uma mudança por PR, com a descrição do porquê.
- Mudou uma decisão de arquitetura ou de escopo? Junte uma ADR curta em `docs/adr/` (contexto, decisão,
  consequências).
- Migration nova:
  - tem de ser compatível com o código anterior (veja `docs/operacao.md`, seção 3);
  - tabela de negócio nova precisa de RLS, grants explícitos, trigger de auditoria e fixtures nos dois
    tenants do `supabase/seed.sql`.
- Rode antes de enviar: `pnpm lint && pnpm typecheck && pnpm test`, e `pnpm test:db` se mexeu em banco.
  O CI roda também o E2E.
- Tela nova entra na navegação (`apps/web/src/components/app-shell/nav.ts`) e passa no teste de
  acessibilidade.

## Falha de segurança

Não abra issue pública: veja o [SECURITY.md](SECURITY.md).

## Licença

Ao contribuir, você concorda que a sua contribuição é publicada sob a [licença MIT](LICENSE).
