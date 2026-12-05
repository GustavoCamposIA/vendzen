# ADR 0037 — Visual "SaaS" das telas internas e a agenda em calendário

- Status: aceito (2026-12-05). Base: [ADR 0015](0015-identidade-visual-salvia-e-lima.md) (cores e tokens).

## Contexto
Depois da Fase 10, o dono achou as telas internas "cruas, sem borda, sem personalidade". A agenda
era uma lista de dias, sem cara de calendário. Ele pediu uma revisão tela por tela, com cartões e o
visual de um SaaS premium. A paleta "Sálvia e lima" (ADR 0015) continua; o problema era a forma.

## Decisão

### 1. Base (vale para todas as telas)
- **Tema** (`globals.css`): brilho suave de lima e verde no alto do fundo, sombras em token
  (`shadow-card`, `shadow-card-hover`, `shadow-field`) e o pontilhado `.bg-dots`. Contrastes iguais
  aos da ADR 0015.
- **Componentes da `ui/`**:
  - campos, seletores e botão `outline` com fundo de cartão e sombra fina;
  - cartão com sombra em token e título `font-semibold`;
  - tabela com cabeçalho em faixa (rótulos pequenos em caixa alta) e respiro maior. Dentro de
    `CardContent` ela encosta nas bordas do cartão;
  - selos `success` (lima), `warning` e `info`;
  - botão `tab`/`tabActive` para abas em pílula.
- **Cabeçalho da página** (`PageHeader`, componente de cliente):
  - o ícone e o grupo saem da navegação (`navMatch` em `nav.ts`, ícones em `nav-icons.ts`). Nenhuma
    tela precisa passar ícone;
  - `icon`, `eyebrow` e `avatarName` trocam quando precisa (a ficha do contato mostra as iniciais).
- **Caminho no topo** (`HeaderCrumbs`): empresa › grupo › tela, só texto. Os links continuam só na
  barra lateral, para não duplicar nomes de link nos testes e no leitor de tela.
- **Superfícies** (`components/surfaces.tsx`, servidor ou cliente): `FILTER_BAR_CLASS`, `StatCard`,
  `SectionTitle`, `Initials`, `SegmentedLinks` e `TableCard`. O `EmptyState` ganhou ícone.

### 2. Agenda em calendário
- `/agenda` tem duas visões (`?vista=semana|mes&data=AAAA-MM-DD`). O `?semana=` antigo continua
  valendo.
  - **Semana:** grade de horas das 8 às 18, que abre para caber as reuniões. Reuniões que se cruzam
    (agenda da equipe) dividem a largura. Há uma linha do "agora" no dia de hoje. No celular a
    semana vira lista.
  - **Mês:** até 3 reuniões por dia e "+N mais"; o número do dia abre a semana.
- As contas são puras e testadas (`apps/web/src/lib/calendar.ts`): `mondayOf`, `monthWeeks`,
  `hourRange`, `layoutDay`, `minutesInZone`. Datas como chave local, no fuso da organização.
- Cor por situação (agendada, realizada, não compareceu, cancelada) só pelos tokens, com legenda.
  Números do período em `StatCard`.

### 3. Telas
- **Início:** faixa de boas-vindas e quatro números do dia (`getHomeSummary`, em `withUser`: a RLS
  vale). Cada número só aparece para quem tem a permissão da tela dele. Os primeiros passos ganharam
  barra de progresso.
- **Inbox:** iniciais na lista, abas em pílula e o painel do contato em cartões.
- **Funil:** colunas com faixa da cor da etapa, contador em pílula e totais em cartões.
- **Agentes:** cartões no lugar da tabela.
- **Listas do CRM:** barra de filtros em cartão e tabela em cartão.
- **Conta:** as telas da conta usam o `PageHeader`.
- **Páginas de erro:** 403/404/503 em cartão com ícone.

## Consequências
- Tela nova ganha ícone e grupo de graça se tiver entrada no `NAV`. Tela fora da barra que pertence
  a outra entra em `EXTRA_ROUTES` (`nav.ts`).
- Lista nova com filtros usa `FILTER_BAR_CLASS`, e a tabela fica num `Card`/`TableCard`. Abas por
  endereço usam `SegmentedLinks` ou o botão `tab`/`tabActive`.
- O Início faz quatro consultas pequenas a mais (contagens com índice; nada de cache, ADR 0007).
- Sem migration e sem mudança de API. O tema escuro continua sem redesenho: não há como ligá-lo pela
  tela.
- O E2E `visual.spec.ts` passa o axe nas telas principais com o visual novo.
