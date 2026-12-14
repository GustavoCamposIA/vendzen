# Fase 16 — roteiro de verificação

## Automático
- `pnpm typecheck`, `pnpm lint`, `pnpm test` (core: `habilidades.test.ts`).
- `pnpm test:db`: `versoes-habilidades.test.ts`, isolamento entre tenants.
- E2E: `apps/web/e2e/habilidades.spec.ts`.

## Na VPS (depois de Admin → Atualizações)
1. **Agente de IA → Habilidades → Nova habilidade**: "Falar de preço" com 2 ou 3 regras.
2. Abra um agente → aba **Habilidades** → marque → **Salvar no rascunho**.
3. Aba **Testar** (versão rascunho): pergunte o preço; a resposta segue a habilidade.
4. Aba **Versões**: no rascunho, **O que mudou** mostra "Habilidades: nenhum → Falar de preço".
   **Publicar** com um motivo; o **Histórico de publicações** mostra você, a hora e o motivo.
5. **Voltar para esta** na versão anterior, com motivo: o histórico mostra "Voltou para".
6. **Copiar para o rascunho** numa versão antiga: o rascunho fica igual a ela, pronto para editar.
7. Edite o texto da habilidade: o agente no ar já responde com o texto novo (sem publicar).
8. Tente apagar uma habilidade em uso: não aparece o botão; desative e veja que sai do prompt.
