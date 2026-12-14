# ADR 0044 — Memória do contato, sentimento e radar

Data: 2026-12-14 · Fase 13 · Status: aceita (roteiro aprovado em [02-roteiro.md](../02-roteiro.md))

## Contexto
A spec (§8, item 6) pede memória do agente, sentimento e radar. Hoje o agente só vê as últimas 30
mensagens da conversa: o que o cliente contou semanas atrás (prefere de manhã, tem medo de agulha,
quem decide) se perde. E a equipe não tem um lugar para ver, de uma vez, as conversas que estão
dando errado agora.

## Decisão
- **Memória = fatos curtos por contato** (`contact_memories`, até 300 caracteres), não resumo
  automático da conversa. O agente grava pela ferramenta `lembrar` (ligável na versão, como
  `criar_tarefa`); a equipe vê, acrescenta e apaga na ficha do contato. As 20 mais novas entram no
  contexto do turno e do passo de follow-up. A visibilidade segue a do contato (carteira). Repetido
  não entra (`sameMemory`); passou de 30 do agente, sai a mais antiga dele (as da equipe ficam).
- **Sentimento é opcional e por empresa** (`organizations.sentiment_enabled`, admin liga em
  Configurações → IA): custa uma chamada por conversa ativa. Trigger enfileira
  `conversation.analyze` 10 min depois da última mensagem do cliente (um job por conversa,
  mensagens novas empurram); o worker faz uma chamada curta como a triagem (modelo barato do
  preset), grava em `llm_calls` (orçamento) e em `conversations.sentiment*` (só o worker).
- **Radar** (`/atendimento/radar`, `inbox.read`): só leitura, regras puras em `radar.ts`
  (`radarSignals`): cliente esperando gente há 15 min (crítico em 1 h), pedido de humano sem
  ninguém pegar (crítico em 10 min), tom negativo/irritado nas últimas 48 h. Sem migration além das
  colunas; a RLS da inbox decide o que cada um vê.
- Pacotes do hub sobem para a versão 2 (agentes com `lembrar`): o hub oferece o modelo novo como
  rascunho, nunca troca o publicado.

## Consequências
- LGPD: `app.erase_contact` embrulha `erase_contact_triagem` e apaga a memória e o motivo do
  sentimento (padrão do 10a).
- Nada muda para quem não liga o sentimento nem a ferramenta: versões publicadas mantêm a lista de
  ferramentas que tinham.
- Resumo automático de conversas longas e memória entre contatos (empresa) ficam fora.
