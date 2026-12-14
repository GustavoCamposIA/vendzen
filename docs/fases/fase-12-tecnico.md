# Fase 12 — Modo agência: plano técnico (12a a 12e)

Status: **entregue** (2026-12-14; falta o roteiro do dono na VPS). O dono aprovou o plano de produto ([fase-12-modo-agencia-plano.md](fase-12-modo-agencia-plano.md),
[ADR 0043](../adr/0043-modo-agencia-clinicas.md)) e pediu, em 2026-12-14, que todas as entregas sejam feitas em
sequência, sem parar para aprovação entre elas. Este arquivo é o desenho de cada uma; o roteiro de verificação
fica em [fase-12-verificacao.md](fase-12-verificacao.md).

## 12a — Hub de modelos de agentes

**Banco** (`20261223000100_modo_agencia.sql`)
- `ai_agents.template_key` (texto) e `template_version` (inteiro): de qual modelo o agente veio. Só na
  criação (`grant insert`), ninguém muda depois.
- `organizations.health_rules` (booleano): liga o piso de saúde. Sem grant de escrita para `authenticated`:
  o instalador liga por `asOrg` depois de a RLS confirmar o gerente; desligar é do console da plataforma.
- `agent_package_installs`: o que foi instalado (pacote, versão, respostas da clínica, ids criados, quem).
  RLS: gerente lê e insere; nada de update/delete; trigger de auditoria; fixtures nos dois tenants.

**Core** (`modelos-agentes.ts`)
- `AGENT_PACKAGES`: pacotes Estética, Emagrecimento e Saúde/consultório (versão 1). O de saúde tem
  pergunta própria de convênios (opcional: sem ela, "só particular"), tipos "Consulta" e "Retorno", agentes
  que nunca leem resultado de exame nem garantem cobertura e passam receita/atestado/laudo para a equipe. Cada um tem perguntas, agentes (chave,
  nome, descrição para a triagem, instruções com lacunas `{{…}}`, ferramentas, agenda sim/não, equipe),
  triagem (membros, reserva, instruções), tipos de consulta e fluxos de follow-up (referenciam agentes pela
  chave).
- `packageAnswersSchema(pkg)` valida as respostas; `renderPackageText` preenche as lacunas;
  `buildInstallPlan(pkg, respostas)` devolve tudo pronto para gravar (puro, testado).
- `HEALTH_RULES`: piso de saúde que entra depois do `PLATFORM_RULES` quando a empresa tem
  `health_rules` (turno, follow-up da IA e teste na tela), montado por `agentSystemPrompt`. Os termos
  proibidos de saúde (`HEALTH_BLOCKED_TERMS`) entram nos guardrails de todo agente da empresa por
  `withHealthTerms` (o `checkReply` reprova).

**Web**
- `server/services/agent-packages.ts`: `listPackages`, `hubOverview` (agentes, triagens, números,
  instalações, checklist) e `installPackage` — uma transação `withUser` que grava fonte FAQ, tipos de
  consulta, agentes + versões (fontes, agenda e equipe já ligados), triagem + membros e follow-ups
  (pausados); depois liga `health_rules` e registra a instalação. Permissões: `ai.manage`,
  `ai.knowledge`, `followups.manage`, `calendar.own` (os tipos de consulta são de quem instala).
- Telas `/ia/hub` (mapa, checklist, pacotes, "versão nova do modelo") e `/ia/hub/[pacote]` (questionário).

## 12b — Agenda que se recupera

**Banco** (mesma migration)
- `bookings.confirmed_at`: confirmação de presença. Equipe grava (`grant update`), o agente grava pelo
  worker. Remarcar limpa a confirmação (trigger).
- Follow-up com entrada `agenda`: `entry_params.events` ⊂ {`nao_compareceu`, `cancelada`}. Trigger em
  `bookings`: virou falta, ou foi cancelada pelo cliente → inscreve nos fluxos ativos de agenda (conversa
  mais recente com mensagem do contato). Reunião nova do contato → para as inscrições de agenda
  ("Marcou um novo horário").

**Core / worker**
- Ferramenta `confirmar_presenca` (só com agenda): marca `confirmed_at` da próxima reunião do contato.
  O contexto do turno diz se cada reunião já está confirmada.
- Lembrete de 1 dia antes pede a confirmação.

**Web**
- Agenda: selo "Confirmada" e botão "Confirmar presença"; editor de follow-up com a entrada "Agenda".

## 12d — Resultados e relatório do mês
- `server/services/results.ts` (`withUser`, RLS): no período, contatos novos por origem, conversas,
  primeira resposta (mediana), resolvidas pela IA × passadas para humano, reuniões (marcadas,
  confirmadas, realizadas, faltas, canceladas), **recuperadas** (reunião nova até 30 dias depois de uma
  falta ou cancelamento do mesmo contato), follow-ups respondidos, leads ganhos e custo da IA. Mês
  anterior para comparar. Regras de conta puras em `@vendzen/core` (`resultados.ts`).
- Tela **Análise → Resultados** (`/analise/resultados`, permissão nova `reports.view`, gerente) e
  **Relatório do mês** para imprimir/PDF. Link de leitura sem login: `/relatorio/{org}/{mes}?e={dia}&t=`
  (`reportShareToken`, HMAC com a chave de segredos derivada da `DATA_ENCRYPTION_KEY`, conferido com
  `safeEqual`), vale 30 dias e um mês só; em `PUBLIC_PREFIXES`. O relatório não leva nome de contato nem o
  custo da IA.

## 12c — Console da agência
- **Admin → Clínicas** (`/admin/clientes`, `withService`, só números; `server/services/agency.ts`): por
  empresa, WhatsApp conectado/total, agentes no ar, conversas da semana, consultas dos próximos 7 dias,
  comparecimento e custo da IA do mês, pacote instalado e alertas (`clinicAlerts`: número caiu, chave com
  erro, alerta de IA aberto, automação/follow-up pausado por erro, jobs mortos na semana).
- **Nova clínica**: cria a empresa com o platform admin como admin (`create_organization`; o limite de
  empresas por usuário não vale para o platform admin) e abre o hub. O dono da clínica é convidado em
  Equipe, como qualquer pessoa.
- **Entrar como suporte**: o platform admin vira membro admin (ou volta a ficar ativo), auditado
  (`platform.support_joined`) na própria empresa, e troca para ela. Na **Equipe** da clínica a pessoa da
  agência aparece com o selo "Agência" (platform admins lidos por service role, só os membros da empresa).
- **Marca da agência**: `platform_settings.brand_name`/`brand_tagline` (migration `marca_da_agencia`),
  formulário em Admin → Configurações; lida por `getBrand()` (`server/services/branding.ts`, service role,
  uma vez por requisição, "Vendzen" se falhar). Aparece na barra lateral do app e do console, no título da
  aba, no login e no relatório do cliente. Os e-mails do worker continuam com o nome de sempre.
- Saúde: o console liga/desliga o piso de saúde de cada empresa (`platform.health_rules_on|off`).

## 12e — Tráfego pago
- `ad_campaigns` (nome, código `^[a-z0-9][a-z0-9-]{1,29}$` único por empresa, canal, `utm_campaign`
  opcional, investimento total em centavos, começo/fim, ativa/encerrada), RLS e grants de gerente,
  auditoria e fixtures (`fb00…`). Permissão `campaigns.manage`.
- `contacts.campaign_id` (FK composta com a empresa, `on delete set null (campaign_id)`), **só por
  trigger**, primeiro toque, nunca sobrescreve: UTM da captação ao criar o contato ou o lead
  (`utm_campaign`/`utm_content` igual ao código ou ao utm) e `#codigo` na mensagem do WhatsApp que abre o
  contato (nenhuma outra dele nas 12 h anteriores; a conversa é uma por número, então quem volta pelo
  anúncio também conta). Só campanha ativa. `authenticated` só lê a coluna.
- Tela **Análise → Campanhas** (`/analise/campanhas`): investimento, contatos, consultas, comparecimentos,
  vendas, **custo por agendamento** e por comparecimento (`campaignMetrics` em `@vendzen/core`,
  `campanhas.ts`), texto pronto do anúncio (`campaignWhatsappText`) e o link `wa.me` do número conectado.
  Os números são de toda a vida da campanha (o investimento é o total, não por mês).

## Regras que continuam valendo
Migrations compatíveis com o código anterior, grants explícitos, RLS com fixtures nos dois tenants,
auditoria por trigger, nada de PII em log, testes (core, banco, E2E com axe) e documentação (ADR, roteiro,
CLAUDE.md).
