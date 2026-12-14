# Fase 14 — roteiro de verificação

## Automático
- `pnpm typecheck`, `pnpm lint`, `pnpm test` (core: `propostas.test.ts`).
- `pnpm test:db`: `catalogo-propostas.test.ts`, `lgpd.test.ts`, isolamento (fixtures nos dois tenants).
- Worker: `apps/worker/test/memoria-sentimento.test.ts` (ferramenta `ver_catalogo`).
- E2E: `apps/web/e2e/propostas.spec.ts`.

## Na VPS (depois de Admin → Atualizações)
1. **CRM → Catálogo** (gerente): cadastre 2 ou 3 serviços com preço. Como atendente, a tela só lista.
2. Abra um contato que já conversou no WhatsApp → cartão **Propostas** → **Nova proposta**.
3. Adicione um item do catálogo (quantidade 2) e um avulso; ponha um desconto e salve. Confira o total.
4. **Baixar PDF**: abra e confira empresa, itens, total e validade.
5. **Enviar pelo WhatsApp**: no seu celular chega o PDF e o texto com o link. A proposta fica "Enviada".
6. Abra o link no celular (sem login), toque em **Aceitar proposta**. Na tela: "Aceita", o sino avisa
   quem criou e a linha do tempo do lead mostra "Proposta aceita".
7. **Agentes → nova versão**: ligue **Consultar catálogo**, publique e pergunte o preço de um serviço
   pelo WhatsApp: o agente responde com o preço do catálogo.
8. Proposta enviada não edita: **Voltar para rascunho**, mude e envie de novo (o link antigo continua o mesmo).
