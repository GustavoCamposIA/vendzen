# ADR 0024 — Solicitações do titular (LGPD) com aprovação, executadas no worker

- Status: aceito (2026-12-03), Fase 5c.

## Contexto
A LGPD (art. 18) dá ao titular o direito de pedir **cópia**, **correção** e **eliminação** dos dados. O
prazo de resposta é de 15 dias (art. 19). Até a Fase 5 havia só o botão "Anonimizar" do contato (Fase 2,
ADR 0010). Ele apagava na hora, sem registro do pedido, e deixava dado pessoal para trás:
- texto e mídia das mensagens;
- identificadores do WhatsApp;
- notas da conversa e do lead;
- anexos;
- títulos de lead e de tarefa com o nome;
- corpo cru dos eventos de captação e do WAHA.

O critério do MVP (spec §9) pede "pedido de apagamento LGPD anonimiza contato, mensagens e embeddings".

## Decisão
1. **Tabela `lgpd_requests`**: org, contato, tipo (`exportar` / `apagar` / `corrigir`), canal de chegada,
   descrição, status, quem pediu, quem decidiu e quando, motivo da recusa, nota de conclusão, prazo,
   recibo (`result`), arquivo da exportação e erro.
   - Status: `aberta → aprovada → executando → concluida`, ou `recusada` (motivo obrigatório), ou `erro`.
     Se der `erro`, o gerente manda de novo.
   - Prazo: `due_at` = abertura + 15 dias.
   - Uma solicitação em andamento por contato e tipo (índice único parcial).
2. **Só gerente e admin** (`lgpd.manage`) veem, registram e decidem (decisão do dono). Atendente e
   leitor não veem a tela nem a tabela (RLS).
   - Registrar = insert com `status = 'aberta'` e `requested_by = auth.uid()`.
   - Decidir: só pela RPC `public.decide_lgpd_request(id, aprovar, motivo)`. Ela confere o papel, muda o
     status e, se aprovou, **enfileira o job no mesmo commit** (`lgpd.erase` / `lgpd.export`, dedupe
     `lgpd:<id>`).
   - `corrigir` não tem job: a equipe corrige o contato pela tela e conclui com uma nota
     (`public.complete_lgpd_request`).
3. **Apagar só por solicitação aprovada.**
   - O "Anonimizar" do contato virou o formulário "Solicitação LGPD do titular", com "apagar" já escolhido.
   - `POST /api/v1/contacts/:id/anonymize` agora cria a solicitação e responde 202 (`lgpd.manage`).
4. **Apagamento** (`lgpd.erase`, worker):
   1. Apaga do Storage os arquivos do titular: mídia, anexos e exportações anteriores, em lotes.
      Arquivo que já não existe não é erro.
   2. Chama `app.erase_contact(org, contato)`, numa transação. Vale para o contato e para os que foram
      unidos a ele. A função:
      - troca o texto das mensagens por "Mensagem apagada (LGPD)", marca a mídia `erased`, zera nome
        do arquivo, texto derivado da mídia, reações e ids externos, e cancela as mensagens que ainda
        estavam na fila;
      - zera os identificadores e o chat do WhatsApp (se a pessoa escrever de novo, vira um contato
        novo);
      - troca por "[removido – LGPD]" as notas da conversa e do lead, o resumo dos casos da IA e o nome
        nos títulos de lead e de tarefa. A linha e o autor ficam;
      - apaga rascunhos, anexos, traces e buscas da IA, eventos crus (captação e WAHA) e os campos dos
        recebimentos de captação;
      - anonimiza o contato: no consentimento fica só que havia e quando foi apagado; `force_human`;
        `erased_at`.
   3. Grava o **recibo** (quantas linhas por tabela e quantos arquivos, sem conteúdo) e conclui.
   - Pode rodar de novo sem estragar nada (o recibo dá zeros).
   - Fica de fora:
     - lead, valor e etapa (são dados da empresa);
     - `opt_outs` (é só hash; manter é o que garante que o número não recebe mais nada);
     - `audit_log`.
5. **`audit_log` intacto** (decisão do dono). Base legal: obrigação legal e exercício regular de
   direitos (art. 7º II e VI, art. 16 I). O acesso continua só com `audit.read`.
   - Durante o apagamento (`app.lgpd_erasure = on`), o `app.audit_row` grava só quais colunas mudaram,
     com o valor "[apagado – LGPD]". Assim a própria cascata não copia o dado para a auditoria.
   - Também durante o apagamento: `app.emit_domain_event` não dispara automação, e
     `app.timeline_immutable` permite reescrever o payload da linha do tempo (id, tipo e data não mudam).
6. **Exportação** (`lgpd.export`): um ZIP com:
   - `dados.json` legível, em português: contato (com o CPF decifrado), consentimento, telefones,
     identidades, leads, notas, tarefas, conversas, mensagens e recebimentos;
   - a mídia que ainda existe, até 200 MB;
   - `LEIA-ME.txt`.

   O arquivo vai para o bucket privado `lgpd-exports` e fica **7 dias**. O download é por URL assinada
   de 5 minutos, gerada a cada clique, e cada download vai para a auditoria (`lgpd.export_downloaded`).
   O job diário `lgpd.cleanup` apaga o que venceu.
7. **"Embeddings"** da spec: as conversas não têm vetores próprios. Os trechos vetorizados
   (`ai_chunks`) são da base de conhecimento da empresa. O que liga o titular à IA (buscas, traces,
   texto derivado da mídia) sai no apagamento.
8. Tempo real: sinal `lgpd` (só ids) para a lista e o detalhe se atualizarem quando o worker termina.

## Desvios do plano
- RPCs `public.decide_lgpd_request` / `public.complete_lgpd_request`, em vez de
  `app.approve_lgpd_request` / `app.reject_lgpd_request`: um ponto só para aprovar ou recusar, chamado
  pela tela e pela API com o papel de quem usa (RLS).
- `GET /api/v1/lgpd-requests/:id/export` responde `{ url, expires_in }` em vez de redirecionar.
  Cliente de API não segue redirect de forma previsível, e a URL curta já é o que importa.
- `POST …/:id/retry` a mais, para a solicitação em `erro`.
- O apagamento roda como serviço (worker, `withOrg`). Quem aprovou fica em `decided_by` e no
  `audit_log` da solicitação, não como `actor_id` de cada linha apagada.

## Consequências
- Nada pessoal é apagado sem um gerente aprovar. O pedido, a decisão e o recibo ficam registrados (é o
  que se mostra à ANPD).
- O contato apagado continua existindo (como "Contato anonimizado"), com seus leads. Os relatórios de
  venda não mudam.
- Um ZIP de exportação tem dado pessoal e CPF em claro: só o gerente baixa, o link dura 5 minutos e o
  arquivo some em 7 dias.
- Backups anteriores ao apagamento ainda têm o dado (até 4 semanas, a retenção do backup). O
  `restore.sh` reaplica os apagamentos concluídos no banco substituído (ADR 0025). Numa recuperação
  do zero, quem reaplica é o gerente, pela lista de solicitações (`docs/operacao.md` §6).
- Portal do próprio titular, encarregado (DPO) e relatório de impacto ficam para a Fase 9.
