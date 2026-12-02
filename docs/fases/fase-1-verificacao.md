# Fase 1 — Fundação · Roteiro de verificação manual

> Pré-requisito: Docker Desktop rodando. Na raiz do projeto:
> `pnpm install` → `pnpm db:start` → `pnpm env:local` → `pnpm dev`.
> Senha de todos os usuários de teste: `Leadify-dev-123`. E-mails chegam em http://127.0.0.1:54324.

## 0. Testes automáticos (antes de tudo)
- [ ] `pnpm test:db` passa — inclui o **isolamento entre tenants** (toda tabela × 4 papéis × ler/alterar/apagar).
- [ ] `pnpm test:e2e` passa (login, RBAC, convites, tokens, idempotência, axe).

## 1. Dois tenants não se enxergam
Use duas janelas (uma anônima).
1. Janela 1: entre como `admin@sorriso.test`. Abra **Equipe** → só pessoas da Clínica Sorriso.
2. Janela 2: entre como `admin@horizonte.test`. Abra **Equipe** → só pessoas da Imobiliária Horizonte.
3. Na janela 1, abra o DevTools e rode:
   `fetch('/api/v1/members',{headers:{'X-Organization-Id':'00000000-0000-4000-b000-00000000000b'}}).then(r=>r.status)`
   → **403**.

## 2. Papéis (RBAC)
1. `leitor@sorriso.test`: vê Início, Equipe (sem botões), Organização (campos bloqueados). Não vê Auditoria nem API tokens.
2. `atendente@sorriso.test`: abrir `/configuracoes/api-tokens` pela URL → página **403 Acesso negado**.
3. `gerente@sorriso.test`: em Equipe, o seletor de papel do convite **não oferece Administrador**.
4. `admin@sorriso.test`: muda o papel de alguém → aparece em **Auditoria** com o nome dele e o antes/depois.
5. Tentar rebaixar o único admin → erro "A organização precisa de ao menos um admin ativo."

## 3. Convite
1. Como `gerente@sorriso.test`, convide `nova@teste.test` como Atendente. Copie o link.
2. Veja o e-mail em http://127.0.0.1:54324.
3. Em janela anônima, abra o link → "Criar conta com nova@teste.test" → cadastre → aceite → cai no Início da Clínica Sorriso como Atendente.
4. Abrir o mesmo link de novo → "Convite indisponível".
5. Logado como outro e-mail, abrir um convite → aviso de e-mail diferente, sem botão de aceitar.

## 4. Cadastro self-service e nova organização
1. `/cadastrar` com um e-mail novo → `/criar-organizacao` → cria "Loja Teste" → Início com "Primeiros passos".
2. Barra lateral → trocar entre organizações (se houver mais de uma).
3. Como `plataforma@leadify.test`: **Admin da plataforma → Configurações** → desligue "Cadastro aberto". Em janela anônima, `/cadastrar` → "Novos cadastros estão fechados".

## 5. MFA
1. Como `atendente@sorriso.test`: menu do usuário → **Segurança** → Cadastrar autenticador → escaneie o QR (Google Authenticator etc.) → código → **guarde os códigos de recuperação**.
2. Saia e entre de novo → pede o código. Marque "Confiar neste dispositivo" → saia e entre → não pede mais.
3. Revogue o dispositivo em Segurança → próximo login pede o código.
4. "Perdi o acesso ao autenticador" → use um código de recuperação → entra e o autenticador é desvinculado.
5. Como `admin@sorriso.test`: **Organização** → ligue "Exigir verificação em duas etapas". Entre como `leitor@sorriso.test` → é levado a cadastrar o autenticador antes de usar o app.

## 6. API e tokens
1. Como `admin@sorriso.test`: **API tokens** → criar com papel máximo Atendente → copie o token (só aparece uma vez).
2. No terminal:
   ```bash
   curl -s http://localhost:3000/api/v1/me -H "Authorization: Bearer tok_..."
   ```
   → `ok: true`, `role: "agent"`, cabeçalho `X-Request-Id`.
3. `curl -s -X PATCH http://localhost:3000/api/v1/organization -H "Authorization: Bearer tok_..." -H "Content-Type: application/json" -d '{"name":"x"}'` → **403**.
4. Revogue o token → a chamada do passo 2 devolve **401**.
5. Idempotência: repita um `POST /api/v1/invitations` com o mesmo `Idempotency-Key` → mesma resposta e cabeçalho `Idempotent-Replayed: true`; com outro corpo → **409**.

## 7. Auditoria
1. Como `gerente@sorriso.test`: **Auditoria** mostra login, convites, mudanças de papel, com data no fuso da organização.
2. Não há como editar/apagar registros (nem pelo banco: `update public.audit_log ...` falha com "append-only").

## 8. Admin da plataforma
1. `plataforma@leadify.test` → **Admin da plataforma**: números, organizações, usuários.
2. Suspenda "Imobiliária Horizonte" → `admin@horizonte.test` perde acesso (vai para criar organização). Reative → volta.
3. `admin@sorriso.test` em `/admin` → **403**.

## 9. Páginas de erro e acessibilidade
- [ ] `/qualquer-coisa` → 404 em português, com "Ir para o início".
- [ ] `/manutencao` → 503.
- [ ] Navegação por teclado: Tab percorre menu lateral e formulários com foco visível.

## Conhecido / fora desta fase
- Rate limit (Redis), Sentry e limite diário dos API tokens: Fase 3 (junto com webhooks e worker).
- Textos das telas ainda não estão em `messages/` (ADR 0007).
- Billing do SaaS: antes da Fase 10 (ADR 0006).
