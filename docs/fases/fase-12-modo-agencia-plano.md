# Fase 12 — Modo agência para clínicas (plano)

Status: **aprovado** pelo dono em 2026-12-14, com as cinco recomendações (abaixo); **entregue** no mesmo dia (12a a 12e, ver [fase-12-tecnico.md](fase-12-tecnico.md)). Decisão: [ADR 0043](../adr/0043-modo-agencia-clinicas.md).
Base: agentes ([ADR 0016](../adr/0016-camada-de-ia-propria-e-chave-por-cliente.md)), equipe e triagem
([ADR 0038](../adr/0038-agentes-em-equipe.md)), agenda ([ADR 0032](../adr/0032-agenda-propria.md),
[0033](../adr/0033-agenda-ia-whatsapp.md), [0040](../adr/0040-agendamento-so-pelo-agente.md)), follow-up
([ADR 0036](../adr/0036-follow-up.md)) e automações ([ADR 0023](../adr/0023-motor-de-automacoes.md)).

## O pedido
O dono vai usar o Vendzen como ferramenta própria de uma **agência de implementação de agentes de IA** para
clínicas de estética, emagrecimento e saúde. Cada clínica é um cliente da agência, com painel, contatos e
número de WhatsApp próprios, sem cruzamento de dados. A agência quer:

- **Modelos de agentes prontos** (um "hub"), cada um treinado para uma função: suporte, agendamento,
  recuperação de agenda, triagem que entende o caso e passa para o agente certo.
- Configurar esses modelos com os dados de cada clínica, rápido.
- CRM completo para agendar, recuperar agenda e acompanhar tudo.
- Relatórios para o cliente e para montar **cases**. Mais adiante, tráfego pago no pacote.
- Modelo de recorrência: a agência mantém agentes, CRM e relatórios no ar.

## O que já existe (e não precisa ser refeito)

| Pedido | O que o Vendzen já tem |
|---|---|
| Um painel por cliente, sem cruzar dados | Multi-empresa com RLS e teste de isolamento; troca de empresa no topo; número de WhatsApp por empresa (WAHA). |
| Agentes por função | Agentes com rascunho/publicação, base de conhecimento, guardrails, orçamento e custo por empresa. |
| Triagem que passa para o agente certo | Triagem por número (11b) e passagem entre agentes (11), com trava de laço. |
| Agendar | Agenda própria, tipos de reunião, horários, Google Agenda e Meet, agente marca e remarca no WhatsApp, lembrete de 1 dia e 1 h. |
| Recuperar | Follow-up por silêncio, etapa ou manual; gatilhos `booking.cancelled` e `booking.no_show` nas automações. |
| CRM | Funil (kanban), contatos, tarefas, campos próprios, captação por webhook, avisos para a equipe. |
| Operação | Escritório dos agentes, execuções e custo da IA, auditoria, LGPD, atualizações e backups pela tela. |

**O que falta:** os modelos prontos e o jeito de instalar tudo de uma vez numa clínica; a recuperação de
agenda como fluxo de primeira classe (hoje dá para montar, mas à mão); uma visão da agência com todos os
clientes; relatórios de resultado; regras próprias de saúde. Tráfego pago fica por último.

## Proposta: quatro entregas e uma opcional

A ordem é a do dinheiro: **primeiro o que coloca uma clínica no ar e gera o primeiro case**, depois o que
deixa a agência escalar para várias clínicas.

### 12a — Hub de modelos de agentes (o coração)
1. **Catálogo de modelos no código** (`@vendzen/core`, `modelos-agentes.ts`, versionado e testado). Um
   **pacote por nicho** (Estética, Emagrecimento, Saúde/consultório), cada um com:
   - **Recepção e triagem**: cumprimenta, entende o que a pessoa quer e passa para o agente certo.
   - **Agendamento (SDR)**: tira dúvida do procedimento, contorna objeção de preço, marca a avaliação.
   - **Confirmação e recuperação de agenda**: confirma a presença, remarca cancelados e quem faltou.
   - **Suporte e pós-procedimento**: dúvidas de quem já é paciente, cuidados depois do procedimento,
     reclamação passa para humano.
   - **Reativação**: chama pacientes parados há X meses para retorno ou manutenção.
   Cada modelo traz o prompt-base com lacunas (`{{clinica}}`, `{{procedimentos}}`, `{{endereco}}` …),
   as ferramentas que usa, a descrição para a triagem, os follow-ups e as automações que o acompanham.
2. **Assistente "Instalar pacote"** na empresa do cliente: um questionário da clínica (nome, endereço,
   procedimentos com faixa de preço, profissionais, horários, formas de pagamento, convênios, política de
   cancelamento e de falta, tom de voz, o que **não** fazer) preenche as lacunas e cria de uma vez:
   agentes (rascunho), a triagem com os membros, uma fonte de conhecimento (FAQ da clínica) pronta para
   indexar, tipos de reunião (avaliação, retorno), fluxos de follow-up e automações **pausados**.
   Nada vai ao ar sem revisão: é a mesma regra de hoje (rascunho → publicar, fluxo nasce pausado).
3. **Tela Hub de agentes** (`/ia/hub`): o mapa da clínica (número → triagem → agentes), situação de cada
   um (publicado, rascunho, sem chave, sem agenda), o modelo e a versão de onde veio, e o checklist do que
   falta para ligar.
4. **Modelo atualizado**: o agente guarda `template_key` e `template_version`. Quando a agência melhora um
   modelo, o hub mostra "versão nova do modelo" e cria um **rascunho** com a melhoria, sem apagar o que foi
   ajustado na mão (comparação lado a lado antes de publicar).

### 12b — Agenda que se recupera sozinha
1. **Confirmação de presença**: a mensagem de lembrete pede confirmação; o agente entende "confirmo",
   "não vou", "posso trocar?" e grava o status (`confirmada`) ou remarca na hora.
2. **Entrada "agenda" no follow-up**: nova entrada de fluxo com três gatilhos — faltou (`no_show`),
   cancelou, não confirmou até X horas antes. O passo pode ser texto fixo ou o agente de recuperação, que
   já oferece horários (`ver_horarios`) e remarca (`remarcar_reuniao`).
3. **Marcar falta**: botão "Faltou" e "Compareceu" na agenda; sem marcação até o fim do dia, aviso para a
   recepção.
4. **Números**: agendadas, confirmadas, comparecimentos, faltas, **recuperadas** (remarcadas depois de
   falta ou cancelamento) — base dos relatórios (12d).

### 12c — Console da agência
1. **Admin → Clientes** (no console da plataforma, que já é o painel da agência): uma linha por clínica com
   número conectado, agentes no ar, conversas da semana, agendamentos, taxa de comparecimento, custo da IA
   no mês e alertas (número caiu, chave sem crédito, orçamento estourando, fila parada).
2. **Criar cliente**: cria a empresa, escolhe o nicho, convida o dono da clínica e já abre o assistente do
   pacote (12a). Checklist de implantação por cliente: número pareado, chave de IA, agenda, base de
   conhecimento, agentes publicados, primeiro agendamento.
3. **Equipe da agência**: a agência entra em todas as clínicas que atende com o papel **admin**; o dono da
   clínica e a recepção entram com papéis menores. Quem é da agência aparece marcado na equipe da clínica.
   O acesso da agência a uma clínica é por vínculo normal (RLS de sempre), registrado na auditoria. Nada de
   "ver tudo" escondido.

### 12d — Relatórios para o cliente e para os cases
1. **Análise → Resultados** em cada clínica: conversas e contatos novos por origem, tempo de primeira
   resposta, quanto a IA resolveu sozinha e quanto passou para humano, agendamentos, comparecimento,
   faltas recuperadas, reativações, funil por etapa e custo da IA.
2. **Relatório do mês**: página para imprimir em PDF ou link assinado de leitura para mandar ao cliente,
   com comparação com o mês anterior. É o material dos cases (com os nomes dos pacientes sempre de fora).

### 12e — Tráfego pago (opcional, depois)
- Origem do contato: anúncio de clique para WhatsApp (quando o WAHA trouxer a referência do anúncio),
  formulário do Meta (pela captação que já existe) e link com UTM.
- Investimento por campanha (digitado no começo; integração com a API de anúncios do Meta só se valer a
  pena) → **custo por agendamento** e por comparecimento no relatório.

## Regras de saúde (valem para tudo acima)
- **Dado de saúde é dado sensível** (LGPD, art. 11). O primeiro contato do agente informa o uso dos dados
  e o link da política da clínica; nada de pedir laudo, exame ou foto de corpo pelo agente; mídia segue a
  retenção da empresa.
- **Piso de saúde nos modelos**, fora do alcance do prompt da clínica (como o `PLATFORM_RULES`): não
  diagnostica, não indica remédio nem dose, não promete resultado, não usa "antes e depois" como promessa,
  sintoma de urgência → orienta procurar atendimento (SAMU 192) e passa para humano na hora.
- Guardrails novos no `checkReply` para essas frases.
- Contratual (fora do código): a clínica é a controladora, a agência é operadora. Vale um contrato de
  tratamento de dados (DPA) em cada cliente. Deixo um modelo em `docs/` como sugestão, não como conselho
  jurídico.

## Ordem sugerida e tamanho
| Entrega | O que libera | Tamanho |
|---|---|---|
| 12a Hub de modelos | Primeira clínica no ar em um dia, com pacote completo | grande |
| 12b Agenda que se recupera | O argumento de venda ("recupero sua agenda") e o primeiro case | médio |
| 12d Relatórios | Prova do resultado para renovar e vender | médio |
| 12c Console da agência | Escalar para 5, 10, 20 clínicas | médio |
| 12e Tráfego pago | Pacote com tráfego | depois |

Cada entrega segue o jeito de sempre: plano aprovado, migrations compatíveis com o código anterior,
testes (core, banco, E2E com axe), roteiro em `docs/fases/` e ADR quando muda decisão.

## Decisões do dono (2026-12-14: "Aprovo", todas como recomendado)
1. **Por onde começar?** Recomendo **12a + 12b juntas** (uma clínica piloto no ar com recuperação de
   agenda) e depois 12d e 12c.
2. **Nichos do primeiro pacote:** recomendo começar por **Estética** e **Emagrecimento** (mesma lógica de
   avaliação + procedimento) e fazer Saúde/consultório depois.
3. **A clínica também entra no sistema?** Recomendo **sim**: o dono da clínica e a recepção entram com
   papéis menores (ver conversas, agenda e relatórios), a agência fica com o admin.
4. **Marca:** a clínica vê "Vendzen" ou a marca da sua agência? Recomendo **marca da agência na
   instalação** (nome, logo e cores pela tela de configurações da plataforma), sem marca por clínica por
   enquanto.
5. **Cobrança das clínicas:** fica fora do sistema por enquanto (você cobra por fora). Se quiser, depois
   reaproveitamos a cobrança pelo Asaas que está sendo feita no Radar de Clientes.
