# ADR 0013 — Setores, visibilidade da conversa e transferência

- Status: aceito (2026-12-03), Fase 3b. Completa a ADR 0009 (carteira) com o ramo "do seu setor".

## Contexto
A spec (§2 e §3) diz que o atendente vê "o que é seu e do seu setor", que a conversa entra na fila de um setor e que a transferência é auditada. Até a 3a, a visibilidade da conversa seguia só a carteira (ADR 0009): o atendente via as dele, as sem responsável e as dos contatos dele. Sem setores, toda conversa sem responsável aparecia para todos os atendentes.

## Decisão
1. **Setores por organização** (`sectors`, `sector_members` com `is_supervisor`). Leitor não entra em setor (trigger `assert_owner_is_member`). Setor arquivado sai das escolhas e as conversas na fila dele voltam para a fila geral.
2. **Visibilidade na RLS** (`app.conversation_visible_v2`). Gerente e admin veem tudo. O atendente vê:
   - as conversas atribuídas a ele;
   - as sem responsável **sem setor** ou de **um setor dele**;
   - **todas** as dos setores que ele supervisiona;
   - as dos contatos da carteira dele (ADR 0009);
   - tudo, se a organização ligou `agents_see_all`.
   Mensagens, notas e histórico herdam a visibilidade da conversa.
3. **Transferência só pela RPC `public.assign_conversation(conversa, pessoa?, setor?, motivo?)`** (security definer).
   - Confere que quem chama vê a conversa e é pelo menos atendente; o destino precisa ser membro ativo e não leitor; o setor precisa existir e não estar arquivado.
   - Assumir é transferir para si; soltar é transferir para ninguém.
   - O motivo vai num GUC da transação; o trigger `app.record_assignment` grava `assignment_events` (append-only, com `actor_kind`), e a auditoria por trigger registra a mudança em `conversations`.
   - Atendente pode transferir para outra pessoa. A spec pede "transferência entre atendentes" e o histórico com motivo dá a rastreabilidade.
4. **Rodízio no worker** (job `conversation.distribute`, criado por trigger quando entra conversa sem responsável num setor com rodízio, ou quando alguém fica Disponível ou muda a capacidade).
   - Trava por organização (`pg_advisory_xact_lock`) e atende a fila da mais antiga para a mais nova.
   - Escolhe, entre os membros do setor com status **Disponível** e abaixo da capacidade, quem tem menos conversas abertas; no empate, quem recebeu há mais tempo (`last_assigned_at`).
   - Sem ninguém disponível, a conversa fica na fila; a tela mostra a posição ("2º na fila").
5. **Disponibilidade** (`attendant_availability`): cada pessoa muda o próprio status; só gerente muda capacidade ou o status de outra pessoa (trigger `availability_guard`).

## Consequências
- Nenhum filtro esquecido na tela vaza conversa de outro setor: o banco já devolve só o permitido.
- A política ficou mais cara (subconsultas em `sector_members`). Há índices por usuário e por setor; se a inbox ficar lenta com muitos setores, o próximo passo é materializar os setores do usuário no JWT.
- Transferir para alguém que não veria a conversa não é bloqueado: quem recebe passa a ver porque vira responsável.
