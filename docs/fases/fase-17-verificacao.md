# Fase 17 — roteiro de verificação

## Automático
- `pnpm typecheck`, `pnpm lint`, `pnpm test` (core: `mcp.test.ts`).
- E2E: `apps/web/e2e/mcp.spec.ts`.

## Na VPS (depois de Admin → Atualizações)
1. **Configurações → API tokens**: crie um token "Claude" com papel **Leitor** e validade.
2. No seu computador, com o Claude Code instalado, rode o comando que a tela mostra (troque `tok_…`
   pelo token). `claude mcp list` mostra o `vendzen` conectado.
3. Peça ao Claude: "quantos leads tenho em cada etapa?" e "busque o contato Maria". Ele usa
   `listar_funis`/`listar_leads`/`buscar_contatos` e responde com os dados da sua empresa.
4. Peça "crie uma tarefa para ligar amanhã": com Leitor ele não tem a ferramenta. Troque por um token
   de Atendente e repita: a tarefa aparece em **Tarefas**, e a auditoria mostra o token como autor.
5. Revogue o token: a próxima chamada do Claude falha (401).
