# ADR 0010 — CPF cifrado com chave própria e busca por blind index

- Status: aceito (2026-12-02)

## Contexto

A spec pede CPF "criptografado + hash". Precisamos mostrar o CPF a quem pode ver o contato, deduplicar e buscar por CPF sem guardar o número em claro.

## Decisão

- Cifragem **AES-256-GCM** na aplicação (`@vendzen/core/pii`), formato `v1.<iv>.<tag>.<dados>` em base64url. O prefixo de versão permite trocar de chave sem migração imediata.
- Chave em `DATA_ENCRYPTION_KEY` (32 bytes em base64), **separada do `APP_SECRET`**: trocar o segredo de sessão/MFA não pode tornar dados ilegíveis, e vice-versa.
- **Blind index**: `cpf_hash = HMAC-SHA256(chave derivada por HKDF de DATA_ENCRYPTION_KEY, "cpf:" + 11 dígitos)`. Igualdade exata para deduplicar (índice único parcial) e buscar.
- `cpf_enc` e `cpf_hash` não têm `GRANT SELECT` para `authenticated` (regra do CLAUDE.md). Para mostrar ou buscar, o servidor confirma a visibilidade do contato sob RLS (`withUser`) e só então lê a coluna com `withOrg`.
- CNPJ não é dado pessoal: fica em claro em `companies.cnpj`.

## Consequências

- Perder `DATA_ENCRYPTION_KEY` = perder os CPFs. Ela entra no backup de segredos da operação.
- Rotação de chave: nova versão (`v2`), leitura aceita as duas, job reescreve os registros. O blind index muda junto e é recalculado no mesmo job.
