# ADR 0027 — O produto passa a se chamar Vendzen

- Status: aceito (2026-12-03).

## Contexto
"Leadify" já é marca registrada de outras empresas, inclusive de software de leads no Brasil. Com o
código prestes a abrir (ADR 0026), o nome pesaria mais. O dono escolheu **Vendzen** depois de
conferir domínio e concorrentes.

## Decisão
1. **Troca completa**: telas, e-mails, documentação, pacotes `@vendzen/*`, variáveis `VENDZEN_*`,
   `/opt/vendzen`, imagens `vendzen-{web,worker}`, header `X-Vendzen-Signature`, skills
   `instalar-vendzen`/`operar-vendzen`, usuários do seed `@vendzen.test` (senha `Vendzen-dev-123`),
   cookies `vzn_org`/`vzn_td`, claims `vzn_org`/`vzn_max_role`, canais `vendzen_jobs`/`vendzen_events`
   e o modelo de captação `formulario_vendzen`.
2. **O que fica com o nome antigo, de propósito:**
   - os rótulos do HKDF `leadify:pii:*` e `leadify:secret:*` (`packages/core/src/pii.ts`). Trocar
     muda as chaves derivadas, e nenhum CPF, chave de IA ou segredo de webhook já cifrado abre mais;
   - o prefixo `lfy_` do nome da sessão no WAHA (coluna gerada `external_name`). Trocar desconecta
     os números já pareados;
   - as migrations até `20261211000100`, que são histórico. A `20261212000100_renome_vendzen.sql`
     redefine as funções que usavam os nomes antigos.
3. **Compatível com o código anterior** (regra da ADR 0025): as funções de RLS ainda aceitam
   `lfy_org`/`lfy_max_role` quando os claims novos não vêm, e a restrição de captação ainda aceita
   `formulario_leadify`. Os dois saem numa migration futura.

## Consequências
- O ambiente local muda de nome: o projeto do Supabase passa a ser `vendzen` (contêineres
  `supabase_*_vendzen`) e o do WAHA, `vendzen-dev`. Os volumes antigos foram copiados para os novos
  sem apagar os antigos.
- Quem já tinha a sessão aberta perde o cookie da empresa ativa e o "dispositivo confiável" do MFA
  uma vez.
- O repositório no GitHub precisa ser renomeado para `vendzen` (o dono faz) antes do próximo push,
  para o `bootstrap.sh` e as imagens do GHCR baterem com os endereços novos.
- Registro do domínio e consulta ao INPI (classe 42) ficam com o dono.
