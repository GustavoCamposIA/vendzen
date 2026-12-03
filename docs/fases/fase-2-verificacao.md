# Fase 2 — Contatos, funil e kanban · Roteiro de verificação manual

> Pré-requisito: Docker Desktop rodando. Na raiz do projeto:
> `pnpm install` → `pnpm db:reset` (aplica a migration da Fase 2 e o seed) → `pnpm env:local` (acrescenta a `DATA_ENCRYPTION_KEY` se o seu `.env.local` for da Fase 1) → `pnpm dev` (sobe **web e worker** juntos).
> Senha de todos os usuários de teste: `Vendzen-dev-123`.

## 0. Testes automáticos (antes de tudo)
- [ ] `pnpm lint && pnpm typecheck && pnpm test` passam (inclui as regras de CRM do `@vendzen/core` e os jobs do worker).
- [ ] `pnpm test:db` passa: isolamento entre tenants nas tabelas novas, carteira por papel (ADR 0009), CPF ilegível para `authenticated`, mesclagem, fila de jobs.
- [ ] `pnpm test:e2e` passa: kanban pelo teclado, perda com motivo, contatos, importação pelo worker, API `/v1` do CRM e axe nas telas novas.

## 1. Funil e kanban
Como `gerente@sorriso.test`:
1. **Funil** abre o quadro "Atendimentos" com o vocabulário da clínica ("Novo paciente", "Agendado", "Desistiu").
2. **Novo paciente** → título, contato novo (nome + telefone) → aparece na coluna **Novo**.
3. Arraste o card com o mouse para **Qualificado** → totais da coluna e "Previsão ponderada" mudam na hora; recarregue → continua lá.
4. Teclado: Tab até o botão de alça (⋮⋮, "Mover …") → **Espaço** pega → **→** vai para a próxima coluna → **Espaço** solta. **Esc** cancela. Um leitor de tela anuncia "Pegou…", "…sobre Qualificado", "…solto em Qualificado".
5. Arraste para **Desistiu** → pede o motivo da perda; cancelar devolve o card ao lugar.
6. Filtros (busca, responsável, etiqueta, situação) mudam a URL e o quadro.

## 2. Página do lead
1. Abra um lead → mude a etapa para **Desistiu** → aparece "Motivo da perda" → escolha "Preço" → **Confirmar perda**. O topo mostra "Motivo da perda: Preço" e o **Histórico** registra "Marcado como perdido (Preço)".
2. Adicione uma nota → aparece com autor e hora (fuso da organização).
3. Anexe um PDF (até 20 MB) → baixe pelo link (link assinado de 5 minutos) → apague.
4. Crie uma tarefa para o lead com prazo → ela aparece em **Tarefas** e no card do quadro.

## 3. Carteira (ADR 0009)
1. `atendente@sorriso.test`: o quadro e **Contatos** mostram só o que é dele e o que está sem responsável; a lista de responsáveis não oferece o leitor.
2. Como `admin@sorriso.test`: **Organização → Carteira de clientes** → marque "Atendentes veem a carteira de toda a equipe" → o atendente passa a ver tudo. Desmarque de novo.
3. `leitor@sorriso.test` vê tudo, mas sem botões de criar, mover ou editar.

## 4. Contatos, CPF e LGPD
1. **Novo contato** com CPF `529.982.247-25` → na página do contato o CPF aparece mascarado → **Mostrar** revela. Em **Auditoria** aparece "viu o CPF de contato" com o nome de quem viu.
2. Busque o contato pelo CPF (com ou sem pontuação) na lista → encontra (blind index; o CPF não fica em texto no banco).
3. Crie um segundo contato parecido → na página do primeiro, **Juntar com duplicado** → telefones, leads e tarefas passam para o primeiro; o duplicado some da lista.
4. Num contato de teste, **Anonimizar** → nome vira "Contato anonimizado", telefones/e-mail/CPF somem, os leads continuam nos relatórios.
5. **Bloquear contato** com motivo → aparece "bloqueado" na lista.

## 5. Importação (worker)
1. **Contatos → Importar** → envie um CSV ou XLSX, por exemplo:
   ```
   nome;telefone;email;convenio
   Ana Teste;(11) 91111-2222;ana@teste.test;Amil
   ```
2. A tela de mapeamento já sugere as colunas (nome, telefone, e-mail; "convenio" pode ir para o campo personalizado Convênio). Escolha o que fazer com duplicados, etiquetas e se cria leads.
3. **Importar** → a barra de progresso anda sozinha → **Concluída** com contadores (criados, atualizados, pulados) e a lista de erros por linha, se houver.
4. Pare o worker (Ctrl+C no `pnpm dev` e suba só o web: `pnpm --filter web dev`), importe de novo → fica **Na fila**; suba o worker (`pnpm --filter worker dev`) → processa.

## 6. Empresas
1. **Empresas → Nova empresa** com o CNPJ `11.222.333/0001-81` → em segundos o card "Receita Federal" mostra razão social, situação, CNAE e endereço (job `company.enrich_cnpj` via BrasilAPI).
2. **Vincular contato** com cargo → aparece em "Pessoas"; o campo de busca limpa depois de vincular.

## 7. Tarefas
1. **Tarefas** → crie uma com prazo, prioridade e "Toda semana" → conclua → a próxima ocorrência aparece com a data seguinte.
2. Abas Minhas / Sem responsável / Todas e Abertas / Concluídas.

## 8. Configurações (gerente ou admin)
1. **Funis**: renomeie o vocabulário, crie uma etapa (entra antes das de fechamento), suba/desça etapas, apague uma etapa com leads (pede para onde mover), arquive um motivo de perda, crie uma tarefa automática ("quando entrar em Proposta, criar 'Enviar proposta' em 1 dia") e mova um lead para lá → a tarefa aparece.
2. **Campos e etiquetas**: crie um campo "Segmento" para empresas → aparece no formulário da empresa. Renomeie uma etiqueta → muda em todos os contatos/leads.

## 9. API `/api/v1` do CRM
Com um token de **gerente** (API tokens → criar):
```bash
TOKEN=tok_...
curl -s localhost:3000/api/v1/pipelines -H "Authorization: Bearer $TOKEN"
curl -s localhost:3000/api/v1/pipelines/<id>/board -H "Authorization: Bearer $TOKEN"
curl -s -X POST localhost:3000/api/v1/leads -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -H "Idempotency-Key: teste-1" -d '{"pipeline_id":"<id>","title":"Pela API","contact":{"name":"Fulano"},"value_cents":150000}'
curl -s -X POST localhost:3000/api/v1/leads/<lead>/move -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"stage_id":"<etapa de perda>"}'      # → 422 "Informe o motivo da perda."
```
Rotas: `contacts` (GET/POST; `/:id` GET/PATCH; `/:id/cpf`, `/:id/merge`, `/:id/anonymize`, `/:id/block`), `companies` (GET/POST; `/:id` GET/PATCH/DELETE), `pipelines` (GET; `/:id/board`), `leads` (POST; `/:id` GET/PATCH/DELETE; `/:id/move`; `/:id/notes`), `tasks` (GET/POST; `/:id` PATCH/DELETE), `attachments/:id` (link de download). Dinheiro sempre em `*_cents` inteiro.

## Conhecido / fora desta fase
- Quadro atualiza a cada 30 s e ao voltar para a aba; tempo real entra na Fase 3 (ver `docs/fases/fase-3-plano.md`, decisão 1).
- Leads ganhos/perdidos aparecem no quadro por 90 dias; o histórico completo fica para os relatórios (Fase 6).
- Textos das telas ainda não estão em `messages/` (ADR 0007).
