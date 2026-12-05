# Fase 11b — Triagem por número (verificação)

Plano: [fase-11-plano.md](fase-11-plano.md) · Decisão: [ADR 0038](../adr/0038-agentes-em-equipe.md).

## O que já foi conferido (automático)

- `packages/core/src/triagem.test.ts`:
  - a pergunta: quem atende o quê, instruções só quando há, texto longo fica com o final;
  - a leitura da resposta: nome sem diferença de acento e maiúscula, com texto e cerca de código em
    volta; "ainda não dá para saber" (null, vazio, "nenhum"); agente fora da lista, JSON quebrado ou
    sem JSON = inválido; certeza estranha é ignorada;
  - o próximo passo: passa para outro agente, fica com o reserva quando ele foi o escolhido, tenta de
    novo até a terceira;
  - o formulário: tira repetidos, modelo em branco = nulo, pelo menos dois agentes.
- `packages/db/test/triagem.test.ts`:
  - todos os membros leem a triagem da empresa, outra empresa não; só gerente cria, muda e troca os
    membros; reserva e membros só da mesma empresa;
  - decisões: gerente lê as da empresa, atendente e leitor não, ninguém grava pela tela;
  - número com agente **ou** triagem, nunca os dois;
  - a marca de triagem pendente: `authenticated` não grava; some quando alguém assume e quando a
    triagem passa para o escolhido;
  - devolver para a IA sem escolher agente vai para o reserva com a triagem pendente; com agente, sem
    triagem; triagem pausada sem agente padrão pede para escolher.
- `packages/db/test/lgpd.test.ts`: o motivo de uma decisão com o nome do titular some no apagamento.
- `apps/worker/test/agent.test.ts` (provedor falso):
  - a triagem escolhe antes da primeira resposta: só o escolhido responde, o evento sai com ator
    `system` e motivo "Triagem: …", e o custo da triagem entra na execução (triagem + resposta);
  - "ainda não sabe" três vezes: o reserva responde e, depois da terceira, a triagem para de rodar;
  - erro do provedor ou resposta fora do formato: o reserva responde na hora.
- `apps/web/e2e/equipe.spec.ts` (Playwright + axe, empresa Horizonte): aba Equipe, criar triagem,
  ligar e desligar no número, decisões vazias, passagem na linha do tempo da conversa.

## Roteiro do dono (local, empresa Sorriso)

Pré-requisitos: `pnpm dev` rodando (web e worker), chave de IA cadastrada, um número conectado e os
agentes "Assistente da clínica" e "Financeiro da clínica" ativos e publicados.

1. Entre como `gerente@sorriso.test` e abra **IA → Triagem**. A "Triagem da recepção" do seed mostra
   2 agentes e o reserva "Assistente da clínica".
2. Abra a triagem → **Números** → **Ligar a este número** no seu número. A confirmação avisa que ela
   entra no lugar do agente que estava lá. O selo muda para "Esta triagem atende". Na ficha do
   Assistente, aba **Números**, o número aparece com "Triagem: Triagem da recepção".
3. De um celular que ainda não falou com o número, mande "Oi".
   - O Assistente (reserva) responde.
   - Em **Triagem → Decisões**: "Ainda não sabia · Ficou com o reserva · tentativa 1".
4. Do mesmo celular, mande "Preciso da segunda via do boleto".
   - Quem responde é o Financeiro.
   - Nas decisões: "Escolheu · Financeiro da clínica", com o motivo e o custo. Clicar na data abre a
     execução, que começa pelo passo "triagem".
   - No **Atendimento**, a linha do tempo mostra "A triagem passou para Financeiro da clínica (IA)".
5. De outro celular, mande "Quero falar sobre boleto" logo na primeira mensagem: a triagem escolhe o
   Financeiro antes de qualquer resposta, e só ele responde.
6. Pause a triagem (Configuração → Situação → Pausada, Salvar) e mande uma mensagem de um terceiro
   celular: sem triagem ativa e sem agente padrão no número, a conversa vai para a fila da equipe.
   Volte a triagem para Ativa.
7. Para terminar, **Desligar** a triagem do número e ligar de novo o agente padrão na ficha dele (aba
   Números).
