# ADR 0009 — Visibilidade da carteira no CRM

- Status: aceito (2026-12-02). Na Fase 3b, a [ADR 0013](0013-setores-e-visibilidade-da-conversa.md) acrescentou o ramo "do seu setor" para as conversas.

## Contexto

A spec (§2) diz: "agent vê só o que é seu/do seu setor; manager vê o todo". Setores só existem a partir da Fase 3, e ela não diz o que o `viewer` vê.

## Decisão

Regra aplicada na **RLS** (e repetida nas telas só por conveniência):

| Papel real do membro | Contatos, leads e tarefas visíveis |
|---|---|
| `viewer` | tudo, só leitura (papel de acompanhamento: dono, financeiro) |
| `agent` | os seus (`owner_user_id` / `assignee_user_id` = ele), os **sem dono** (fila para pegar) e os contatos dos leads dele |
| `manager`, `admin` | tudo |

- A organização pode liberar tudo para atendentes: `organizations.agents_see_all` (configuração em Organização).
- A visibilidade usa o **papel real** do membro (`app.crm_full_org_ids()`), não o teto do API token: um atendente não amplia o que vê criando um token "leitor".
- Escrita usa o papel com teto (`app.has_role`): atendente pega lead sem dono, mas só gerente passa lead para outra pessoa. O responsável precisa ser membro ativo da organização (trigger).
- Empresas, funis, etiquetas e campos personalizados são visíveis para toda a equipe.
- Filhos do lead (notas, anexos, timeline) seguem a visibilidade do lead via `EXISTS` sob RLS.

## Consequências

- Nada de filtro "esquecido" na tela vaza carteira: o banco já devolve só o permitido.
- Na Fase 3, "do seu setor" entra como mais um ramo da mesma política.
