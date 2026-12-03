# Fase 5 — Captação e automações · Roteiro de verificação manual

> Pré-requisito: o da [Fase 3a](fase-3a-verificacao.md) (`pnpm db:start`, `pnpm env:local`, `pnpm waha:start`, `pnpm dev` e um número pareado em **Canais → Conexões**).
> Senha de todos os usuários de teste: `Leadify-dev-123`.
> Decisões desta fase: [ADR 0022](../adr/0022-captacao-por-url-secreta.md) (captação) e [ADR 0023](../adr/0023-motor-de-automacoes.md) (automações).
> Tudo fica em **Canais → Webhooks e automações**, com as abas **Automações**, **Receber dados** e **Atividade**. Só gerente e admin veem.

## 0. Testes automáticos (antes de tudo)
- [ ] `pnpm lint && pnpm typecheck && pnpm test` passam. Em `@leadify/core` isso cobre:
  - extração por caminho, os modelos de mapeamento, a isca e o tempo mínimo do formulário;
  - o avaliador de condições (operadores, fuso, horário), as variáveis do texto e os esquemas das regras.
- [ ] `pnpm test:db` passa.
  - **Banco** (`packages/db/test/automacoes.test.ts`):
    - fontes, recebimentos, regras e execuções só do gerente, sem cruzar empresas;
    - token e segredos sem SELECT para a tela;
    - regra nova nasce pausada; ativar grava quem revisou;
    - evento e job no mesmo commit, só com regra ativa, com ator e profundidade;
    - uma execução por regra e evento; o recebimento cria o job `capture.process`.
  - **Worker** (`apps/worker/test/automation.test.ts`):
    - captação cria contato e lead, reaproveita o contato e o lead aberto, ignora spam e envio vazio, alterna o rodízio;
    - a regra do formulário põe a tag e enfileira a boas-vindas (ator `automation`);
    - regra pausada não dispara; condição e teto por contato; opt-out pula o passo;
    - esperar e continuar; o laço para na profundidade 3; "lead parado" dispara uma vez;
    - 20 falhas pausam a regra;
    - webhook externo: IP privado recusado, 500 e depois 200 com a mesma `Idempotency-Key` e assinatura.
  - O banco precisa estar **só com o seed** (`pnpm db:reset`): os testes de carteira e conversas contam linhas.
- [ ] `pnpm test:e2e` passa (pare o `pnpm dev` antes: o E2E sobe o próprio worker com o WAHA falso). `e2e/automacoes.spec.ts`:
  - navegação e acessibilidade;
  - atendente recebe "Acesso negado";
  - formulário → contato, lead e boas-vindas no WAHA falso, com a execução em Atividade.

## 1. Receber dados (gerente)
Como `gerente@sorriso.test`, em **Canais → Webhooks e automações → Receber dados**:
1. O seed tem **Formulário do site** (URL terminada em `…riso`). A URL do seed é `http://localhost:3000/api/capture/cap_seed_sorriso` (só dev).
2. **Nova fonte**:
   - Nome "Landing de Natal", tipo **Webhook de outra ferramenta**, de onde vem **Genérico**, funil e etapa **Novo**, tags `natal`.
   - Depois de **Criar fonte**, o diálogo mostra a URL **uma vez**. Copie e feche.
3. Na lista, **Testar** → em instantes, **7 dias: 1 leads**.
   - Abra **Configurar**: em **Recebidos**, "Lead de Teste" aparece **Processado**, com o contato e o lead (novo).
   - O lead está no kanban, na etapa Novo, com as tags `natal` e `teste`.
4. Mande pelo terminal (troque a URL):
   ```powershell
   curl.exe -X POST "SUA_URL" -H "Content-Type: application/json" -H "Idempotency-Key: teste-1" -d '{\"dados\":{\"whats\":\"11987654321\",\"nome_completo\":\"Carla Dias\"},\"origem\":\"natal\"}'
   ```
   - A resposta é 202 `{ ok: true, data: { capture_id } }`. Repetindo o comando, a resposta é 200 com `duplicate: true` e nada novo aparece.
   - Em **Recebidos**, o envio aparece **Ignorado — Sem telefone nem e-mail válido**: os campos estão dentro de `dados`.
5. **Mapeamento dos campos**: o exemplo já vem com o último corpo recebido.
   - Em **Nome**, escreva `dados.nome_completo`; em **Telefone**, `dados.whats`. Os caminhos aparecem como sugestão, e a coluna da direita mostra "→ Carla Dias" e "→ 11987654321".
   - **Salvar mapeamento**. Em **Recebidos**, **Processar de novo** → **Processado**, com o contato "Carla Dias".
6. Mande o mesmo telefone com outro nome e um e-mail (outra `Idempotency-Key`):
   - o contato **não duplica**: ganha o e-mail e mantém o nome;
   - o lead aberto também é reaproveitado ("atualizado"), com uma nota com a mensagem.
7. **Gerar nova URL** (confirma): a URL nova aparece uma vez, e a antiga responde **404** no `curl`.
8. Desative a fonte (**Desativar**): a URL responde **410**.
9. Exigir assinatura: em **Configuração**, marque **Exigir assinatura** e salve.
   - O segredo aparece uma vez. Sem o cabeçalho `X-Leadify-Signature`, a URL responde **401**.
   - n8n: nó HTTP Request com o cabeçalho `X-Leadify-Signature` = HMAC-SHA256 (hex) do corpo, usando o segredo.

## 2. Formulário pronto no site (critério do MVP, com o seu celular)
1. Em **Automações**, abra **Boas-vindas ao lead do site** (do seed).
   - QUANDO: "Formulário ou webhook recebido" da fonte **Formulário do site**.
   - ENTÃO: adicionar a tag `boas-vindas` e **Enviar WhatsApp** com `{{contato.primeiro_nome}}`.
   - Com o envio na lista, o editor mostra o aviso de risco de banimento e de base legal (LGPD).
2. Escolha o seu número em **Enviar pelo número**, salve e clique **Ativar**.
   - O status fica **Ativa**, com "Ativada por Gerente Sorriso em …".
3. Na lista de fontes, **Gerar nova URL** do **Formulário do site**. Copie o **Formulário HTML**, cole num arquivo `teste.html`, abra no navegador e preencha com o **seu celular**, marcando o consentimento.
   - Enviar rápido demais (menos de 2,5 s) é tratado como robô e aparece **Ignorado**.
4. A página de agradecimento aparece. Em segundos:
   - chega a boas-vindas no seu WhatsApp, com o seu primeiro nome e "Clínica Sorriso";
   - o contato tem a tag `boas-vindas` e `contacts.consent.captacao` com o texto e a data;
   - no lead, a linha do tempo mostra **"Automação: Boas-vindas ao lead do site"**;
   - em **Atividade → Execuções**, a execução aparece **Concluída**. Clicando nela, o passo a passo mostra "1. Adicionar tag — Feito" e "2. Enviar WhatsApp — Feito".
5. Responda **SAIR** no seu WhatsApp e mande o formulário de novo (espere 24 h ou suba o teto da regra):
   - o passo de envio fica **Pulado**, com o motivo de opt-out;
   - nada é enviado.

## 3. Construtor de regras
1. **Nova automação → Lead parado na etapa**, 0,05 hora (3 min), funil Padrão.
   - ENTÃO: **Criar tarefa** "Retomar {{contato.nome}}" para o responsável pelo lead. Salve e ative.
   - Em até 5 min (varredura), cada lead parado ganha a tarefa **uma vez**. Mover o lead de etapa e esperar de novo cria outra.
2. **Testar com um contato** (sem executar): busque um contato e clique **Testar**. Aparecem:
   - cada condição com o valor atual;
   - cada ação com o texto já trocado;
   - os avisos (ex.: sem telefone).
   Nada muda no banco.
3. Laço: regra A "tag `a` adicionada → adicionar `b`" e regra B "tag `b` → adicionar `a`" ativas.
   - Pôr `a` num contato gera a cadeia, que para na profundidade 3 com uma execução **Pulada** ("Cadeia de automações longa demais…").
4. **Chamar webhook externo** com `https://webhook.site/<seu id>`:
   - o segredo aparece uma vez;
   - a requisição chega com `X-Leadify-Signature: t=…,v1=…` e `Idempotency-Key`.
   - Com `http://localhost:3000`, o passo dá **Erro** "Endereço interno ou reservado…".
5. Regra que sempre falha (ex.: webhook para um domínio que não existe): depois de 20 falhas seguidas, fica **Pausada por erros**, e aparece a faixa vermelha na lista.

## 4. API
Com um token de API (admin, **Configurações → API tokens**):
- `GET /api/v1/webhook-sources`, `GET /api/v1/webhook-sources/{id}/captures`.
- `POST /api/v1/automations` (nasce `pausada`), `POST /api/v1/automations/{id}/activate`, `POST /api/v1/automations/{id}/dry-run` com `{ "contact_id": "…" }`.
- `GET /api/v1/automation-runs?status=erro` e `POST /api/v1/automation-runs/{id}/retry`.
- Token de atendente → 403 em todas.

## 5. Isolamento
- Como `atendente@sorriso.test`, **Canais → Webhooks e automações** não aparece no menu, e a URL dá **Acesso negado**.
- Como `gerente@horizonte.test`, nada da Sorriso aparece (nem fontes, nem regras, nem execuções).
