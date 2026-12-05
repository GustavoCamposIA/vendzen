# Fase 11a — Passagem entre agentes (verificação)

Plano: [fase-11-plano.md](fase-11-plano.md) · Decisão: [ADR 0038](../adr/0038-agentes-em-equipe.md).

## O que já foi conferido (automático)

- `packages/core/src/equipe.test.ts`:
  - `transferGuard`: sem passagem, a terceira em 24 h, passagens velhas, devolver em 30 min;
  - colega pelo nome sem diferença de acento e maiúscula; a ferramenta com o enum dos nomes e o que
    cada um atende; entrada exige colega e motivo;
  - a ferramenta só entra com colegas, logo antes de `transferir_para_humano`;
  - o bloco de chegada (apresenta-se só na primeira vez) e a entrada dele no contexto do turno.
- `packages/db/test/equipe.test.ts`:
  - equipe no rascunho: colega da empresa sim; o próprio agente, agente de outra empresa e repetido
    não; publicada, fica fixa; atendente não grava;
  - `app.transfer_to_agent`: só service role; troca o dono e grava o evento com origem, destino, ator e
    motivo; recusa sem mudar nada quando o dono mudou, o colega está pausado, o contato é "só humano" ou
    o colega é de outra empresa;
  - `agent_transfers`: cada empresa vê só as suas, o leitor só as das conversas que vê, ninguém grava
    pela tela.
- `packages/db/test/lgpd.test.ts`: motivo e resumo de uma passagem com o nome do titular somem no
  apagamento (varredura de todas as colunas).
- `apps/worker/test/agent.test.ts` (provedor falso):
  - A passa para B: B responde às mesmas mensagens na hora, o texto de A não sai, as execuções ficam
    "Passou para colega" e "Respondeu", com o evento e a passagem gravados;
  - colega pausado não é oferecido;
  - devolver em 30 min para quem passou leva a conversa para uma pessoa, com o motivo.
- "Pessoa assumiu no meio do turno" não tem teste no worker (não dá para parar o turno no meio com o
  provedor falso). A recusa está coberta no banco: `transfer_to_agent` não troca quando o dono mudou.

## Roteiro do dono (local, empresa Sorriso)

Pré-requisitos: `pnpm dev` rodando, chave de IA da empresa cadastrada e um número conectado com o
agente "Assistente da clínica" como padrão.

1. Entre como `gerente@sorriso.test`, abra **IA → Agentes → Financeiro da clínica** e confira em
   **O que este agente atende**: "Segunda via de boleto, parcelamento, reembolso e pagamentos." Se o
   agente não estiver publicado, publique.
2. Abra **Assistente da clínica → Equipe** e marque "Financeiro da clínica" (no seed novo já vem
   marcado). Salve e publique o rascunho. Na lista de versões, a nova mostra "· passa para Financeiro da clínica".
3. Na aba de teste do Assistente, escreva "Preciso da segunda via do boleto". Aparece "→ Passaria para
   Financeiro da clínica, que continuaria a conversa".
4. Do seu celular, mande ao número: "Oi, preciso da segunda via do boleto".
   - Chega **uma** resposta, do Financeiro, apresentando-se em uma frase e já tratando do boleto.
   - No **Atendimento**, a conversa mostra "Com a IA (Financeiro da clínica)". Na linha do tempo:
     "Assistente da clínica (IA) passou para Financeiro da clínica (IA)" com o motivo. No painel ao
     lado, **Passagem entre agentes** com o resumo.
   - Em **IA → Execuções**, filtre por "Passou para colega": a execução do Assistente mostra os passos
     "Texto não enviado" e "Passou para colega".
5. Laço: na ficha do Financeiro, ponha o Assistente na equipe e publique. No celular, escreva "na
   verdade quero marcar uma consulta". Se o Financeiro tentar devolver, a conversa vai para a fila da
   equipe com o motivo "Os agentes passaram a conversa de um para o outro demais" e o aviso de
   passagem para humano aparece no sino.
6. Pausar: pause o Financeiro e mande um assunto de boleto numa conversa nova. O Assistente responde
   ele mesmo (o colega pausado não é oferecido), e a aba Equipe mostra "Não recebe agora" ao lado do
   Financeiro.
