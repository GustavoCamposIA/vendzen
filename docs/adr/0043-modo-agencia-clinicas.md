# ADR 0043 — Modo agência para clínicas

- Status: aceito (2026-12-14). Plano: [fase-12-modo-agencia-plano.md](../fases/fase-12-modo-agencia-plano.md).
- Base: [ADR 0016](0016-camada-de-ia-propria-e-chave-por-cliente.md), [0036](0036-follow-up.md),
  [0038](0038-agentes-em-equipe.md), [0040](0040-agendamento-so-pelo-agente.md).

## Contexto
O dono vai operar o Vendzen como uma agência que implanta e mantém agentes de IA em clínicas de estética,
emagrecimento e saúde, com recorrência. Hoje o produto é "multi-nicho por configuração" (spec): cada
empresa monta os próprios agentes do zero. Montar uma clínica leva horas e depende de quem sabe escrever
prompt, e não existe uma visão da agência sobre todos os clientes nem relatório de resultado.

## Decisão
- **Nicho por pacote, não por código.** O núcleo continua multi-nicho. Os modelos de agentes, follow-ups e
  automações das clínicas são dados versionados em `@vendzen/core` (`modelos-agentes.ts`), instalados numa
  empresa por um assistente. O que é instalado nasce rascunho ou pausado, como qualquer agente ou fluxo.
- **Rastro do modelo.** O agente guarda de qual modelo e versão veio. Modelo novo vira **rascunho** com a
  melhoria, nunca troca o publicado sozinho.
- **Agência = console da plataforma.** O platform admin é a agência. A visão de todos os clientes fica em
  `/admin` (`withService`, só leitura de números, sem conteúdo de conversa). Para mexer numa clínica, a
  agência é **membro** dela (papel admin), com a RLS e a auditoria de sempre. Nada de acesso escondido.
- **Piso de saúde.** Regras que a clínica não desliga (não diagnosticar, não indicar remédio, não prometer
  resultado, urgência → humano e SAMU 192) entram junto do `PLATFORM_RULES` e no `checkReply` dos modelos
  de saúde.
- **Recuperação de agenda é do produto.** Confirmação de presença, falta e cancelamento viram entrada de
  follow-up e números próprios, em vez de automação montada à mão.

## Consequências
- O catálogo de modelos passa a ser parte do produto: mudar um modelo é mudança de código, com teste e
  versão nova, e chega às clínicas pela atualização normal.
- Instalações de terceiros (código aberto) também recebem os pacotes; quem não atende clínica
  simplesmente não instala.
- Dado de saúde aumenta a exigência de LGPD: a agência precisa de contrato de operador com cada clínica, e
  os relatórios e cases nunca levam nome de paciente.
- Tráfego pago entrou na própria fase (12e): campanha por código/UTM no primeiro toque do contato, por
  trigger, e custo por agendamento e por comparecimento.
- A marca é **uma por instalação** (`platform_settings.brand_name`): as clínicas veem o nome da agência no
  lugar de "Vendzen"; marca por clínica não entra.

## Entregas
Plano técnico em [fase-12-tecnico.md](../fases/fase-12-tecnico.md) e roteiro em
[fase-12-verificacao.md](../fases/fase-12-verificacao.md): 12a hub de modelos, 12b agenda que se recupera,
12c console das clínicas e marca, 12d resultados e relatório do mês, 12e campanhas. Depois, no mesmo
modelo de dados, o pacote Saúde/consultório (convênios, exames, receitas e atestados).
