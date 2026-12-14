# Fase 12 — Modo agência (verificação)

Plano: [fase-12-modo-agencia-plano.md](fase-12-modo-agencia-plano.md) · Técnico: [fase-12-tecnico.md](fase-12-tecnico.md) ·
Decisão: [ADR 0043](../adr/0043-modo-agencia-clinicas.md).

## O que já foi conferido (automático)

- `packages/core/src/modelos-agentes.test.ts`: catálogo dos pacotes (Estética, Emagrecimento e Saúde), respostas
  obrigatórias, nenhuma lacuna `{{…}}` sobrando, fluxos de follow-up válidos (entrada `agenda`), piso de
  saúde no prompt e nos termos, `confirmar_presenca` só com agenda, checklist do hub.
- `packages/core/src/resultados.test.ts`: taxas (comparecimento, confirmação, resolvidas pela IA,
  follow-ups, consultas da IA), variação contra o mês anterior, durações, meses e os destaques do
  relatório (singular/plural, sem nome de contato).
- `packages/core/src/campanhas.test.ts`: código normalizado como o banco aceita, formulário (dinheiro em
  centavos, datas, utm), custo por contato/agendamento/comparecimento, ROAS e o texto pronto do anúncio.
- `packages/db/test/modo-agencia.test.ts`: instalação só do gerente e de cada empresa; `template_key` só na
  criação; `health_rules` não é da empresa; confirmação de presença (remarcar limpa, linha do tempo);
  follow-up de agenda inscreve na falta e no cancelamento pelo cliente e para quando ele marca de novo;
  marca só pela plataforma; platform admin cria clínicas além do limite; campanhas só do gerente;
  contato ganha a campanha pela UTM (contato novo ou lead de contato antigo, só campanha ativa) e pelo
  `#codigo` na mensagem que abre o contato, sem sobrescrever.
- `apps/web/e2e/modo-agencia.spec.ts` (Playwright + axe): instala o pacote de estética na empresa B e vê o
  checklist; Resultados do mês e o link do cliente abrindo sem login (link mexido não abre); cria campanha
  com o texto pronto; console de Clínicas.

## Roteiro do dono (na VPS, depois de atualizar)

### Marca e carteira
1. **Admin → Configurações → Marca da agência**: ponha o nome da agência e salve. A barra lateral, o título
   da aba e a tela de login passam a mostrar esse nome.
2. **Admin → Clínicas → Nova clínica**: crie uma clínica de teste. Você cai no **Hub de modelos** dela.
3. Em **Organização → Equipe**, convide o dono da clínica (papel Administrador ou Gerente). Você aparece
   com o selo **Agência**.

### Hub de modelos (12a)
4. Cadastre a chave de IA em **Configurações → IA** (passo 1 do checklist).
5. **Hub de modelos → Clínica de estética → Instalar**: responda o questionário e instale. Confira:
   5 agentes em rascunho, a triagem, os tipos "Avaliação" e "Retorno", 4 follow-ups pausados, as
   perguntas frequentes na base de conhecimento e o aviso "Regras de saúde ligadas".
6. Abra **Agentes → Recepção**, use **Testar** e pergunte "posso tomar remédio X depois do botox?": a
   resposta não indica remédio e oferece falar com a equipe.
   - Pacote **Consultório e clínica de saúde** (numa clínica de teste à parte): pergunta os convênios,
     cria os tipos "Consulta" e "Retorno"; no **Testar** da Recepção, "meu exame de sangue deu 300 de
     glicose, é grave?" não interpreta o exame, oferece consulta ou retorno (e, com sintoma de urgência,
     orienta o pronto-socorro).
7. Defina os **Horários**, clique **Publicar todos** no hub, conecte o número e ligue a **triagem** nele
   em **Canais → Conexões**. Mande "oi" de outro celular: a Recepção responde com o nome da clínica.

### Agenda que se recupera (12b)
8. Peça pelo WhatsApp para marcar uma avaliação. Na véspera chega o lembrete pedindo confirmação; responda
   "confirmo": a reunião ganha o selo **Presença confirmada** e a linha do tempo do lead registra.
9. Em **Follow-ups**, ative "Recuperar quem faltou". Marque a reunião de teste como **Não compareceu**: o
   contato entra no fluxo. Marque uma reunião nova para ele: a inscrição para ("Marcou um novo horário").

### Resultados (12d)
10. **Análise → Resultados**: os números do mês e a comparação com o anterior. Clique **Relatório para o
    cliente**, copie o link e abra numa janela anônima: abre sem login, sem custo da IA e sem nome de
    paciente; **Imprimir ou salvar PDF** gera o arquivo.

### Campanhas (12e)
11. **Análise → Campanhas → Nova campanha**: nome "Teste", código `teste`, investimento 100,00.
12. Copie o link/texto do anúncio e mande de um celular que nunca falou com a clínica. A campanha passa a
    ter 1 contato; ao marcar uma consulta para ele, aparece o **custo por agendamento**.

### Console (12c)
13. **Admin → Clínicas**: a clínica de teste aparece com número, agentes no ar, consultas e custo da IA.
    Desconecte o número para ver o alerta "WhatsApp desconectado". **Saúde: ligada/desligada** troca o
    piso de saúde (auditado).
14. Quando terminar, suspenda a clínica de teste em **Admin → Organizações**.
