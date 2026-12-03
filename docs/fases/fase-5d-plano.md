# Fase 5d — Código aberto e instalação guiada pelo Claude (plano)

- Status: **implementado** (2026-12-03). Aprovado pelo dono com as três recomendações; o e-mail dos commits antigos ficou para ele decidir antes de abrir.
- ADR: **0026 — Código aberto (MIT) e instalação própria** (revê a ADR 0006).
- Desvios na implementação:
  - o `set-secret.sh` virou `infra/set-env.sh`, que também muda valores sem segredo (SMTP, domínio);
  - a skill `operar-vendzen` saiu junto;
  - entrou a correção do CI, vermelho desde a 4a por causa do provedor de IA falso na build de
    produção;
  - o cadastro usa a chave `signup_enabled`, que já existia, mais a nova `org_creation_open`, em vez
    de uma variável `VENDZEN_SIGNUP`.

## Objetivo
Qualquer pessoa com uma VPS e um domínio instala o Vendzen sem saber Docker, nesta ordem:
1. Entra na VPS por SSH.
2. Roda **um comando** copiado do README.
3. Faz login no Claude e escreve "quero instalar o Vendzen".

A partir daí o Claude da VPS já sabe o roteiro. Ele confere a máquina, faz as perguntas, explica o DNS
e o SMTP, instala, resolve os erros comuns e deixa o app pronto, com WhatsApp e IA configurados pela
tela.

## Quem pode instalar (requisitos que vão no README)
| Item | Mínimo |
|---|---|
| VPS | Ubuntu 24.04 limpa, 2 vCPU, 4 GB de RAM (o instalador cria 4 GB de swap se faltar memória) |
| Domínio | um subdomínio que a pessoa consiga apontar para o IP da VPS (registro A) |
| Claude | conta **paga** do Claude (Pro ou superior) ou uma chave da Console. O plano grátis não inclui o Claude Code |
| E-mail | um SMTP para os e-mails de login e convite (Brevo, Resend, Amazon SES…) |

O Claude Code roda só durante a instalação e a manutenção. O Vendzen não depende dele.

## Parte A — Código aberto
1. **`LICENSE`** MIT ("Copyright (c) 2026 Gustavo"; ponha o nome completo, se quiser).
2. **README novo**, em pt-BR: o que é, prints, instalação em 3 passos, requisitos, desenvolvimento local
   e links para a documentação. A parte de dev que já existe vai para `docs/desenvolvimento.md`.
3. **`SECURITY.md`** (como reportar uma falha sem abrir issue pública) e **`CONTRIBUTING.md`** curto
   (pt-BR, fases, ADR, testes).
4. **ADR 0026.** O código fica aberto e serve a dois usos:
   - **instalação própria**: uma empresa (ou poucas) na VPS dela. É o padrão do instalador;
   - **SaaS**: como hoje, com cadastro aberto.

   A diferença é uma variável, `VENDZEN_SIGNUP`:
   - `fechado` (padrão do instalador): só a **primeira conta** cria uma empresa. As outras pessoas
     entram por convite, e o admin da plataforma pode criar empresas no `/admin`;
   - `aberto`: o que existe hoje.

   O controle fica na criação da empresa (action + RLS/RPC), não só no `/cadastrar`. O endpoint
   `/auth/v1/signup` do Auth fica público, porque o convite precisa dele. Uma conta sem empresa não
   vê nada.
5. **Antes de abrir o repositório** (já conferido):
   - O histórico (8 commits) não tem chave real. Os achados são chaves falsas dos testes
     (`sk-ant-teste-…`) e os telefones fictícios do seed. O `.env.local` nunca foi commitado.
   - O seu **e-mail pessoal aparece como autor** dos 8 commits e fica público junto. Ver a decisão 3.
   - O nome "Vendzen" já é usado por outras empresas de software. Num projeto aberto isso pesa mais;
     só fica o aviso.
6. **Tornar público:** você faz no GitHub (Settings → General → Danger Zone), no fim desta fase, depois
   de revisar o README.

## Parte B — Instalação guiada pelo Claude
1. **`infra/bootstrap.sh`**: o comando único do README.
   ```
   curl -fsSL https://raw.githubusercontent.com/GustavoCamposIA/vendzen/main/infra/bootstrap.sh | sudo bash
   ```
   O script:
   - confere o Ubuntu e o root;
   - instala o git e clona o repositório em `/opt/vendzen/app`;
   - cria a swap se faltar RAM;
   - instala o Claude Code (`curl -fsSL https://claude.ai/install.sh | bash`, o instalador oficial);
   - termina mostrando:
     ```
     cd /opt/vendzen/app && claude
     ```
     e "escreva: quero instalar o Vendzen".

   O script não instala o Vendzen em si. Quem instala é o Claude, conversando com a pessoa.
2. **Skill `.claude/skills/instalar-vendzen/SKILL.md`**, o roteiro do Claude da VPS. Ela é carregada
   sozinha quando a pessoa pede para instalar.
   - **Jeito de falar:** pt-BR simples, uma pergunta por vez. Explica cada passo antes de rodar e
     nunca assume que a pessoa conhece Docker ou DNS.
   - **Pré-voo:** `install.sh --check` (sistema, RAM, disco, portas 80/443 livres, saída para a
     internet), sem mudar nada.
   - **Perguntas:** domínio, e-mail do certificado e SMTP. Para cada uma, explica o que é e onde
     conseguir. Exemplo: o passo a passo do registro A nos painéis mais comuns (Registro.br,
     Cloudflare, Hostinger, GoDaddy).
   - **DNS:** confere com `dig` até apontar para a VPS e explica que pode levar alguns minutos.
   - **Instalação:** roda o `install.sh` sem perguntas e acompanha etapa por etapa.
   - **Erros comuns:** uma tabela com o sintoma, o comando de diagnóstico e a correção. Cobre porta 80
     ocupada (Apache/Nginx da imagem da VPS), DNS errado, limite do Let's Encrypt, falta de memória
     no build, SMTP recusado e Docker sem rede. Fora da tabela, a regra é ler o `docker compose logs`
     e explicar o que achou antes de mexer.
   - **Depois de no ar:**
     1. a pessoa cria a conta e confirma o e-mail;
     2. o Claude roda o `admin-grant.sh`;
     3. o Claude guia a conexão do WhatsApp (QR na tela);
     4. o Claude guia o cadastro da chave de IA (na tela);
     5. a pessoa baixa a cópia do `.env` para o computador dela (o Claude dá o comando `scp` pronto
        para o sistema dela);
     6. o Claude roda um backup de teste;
     7. o Claude mostra um resumo final do que ficou configurado.
3. **Skill `operar-vendzen`**, para o dia a dia: atualizar, fazer e restaurar backup, ver logs, trocar
   o SMTP, "o app caiu", espaço em disco e renovar o certificado. Ela embrulha os scripts que já
   existem e o `docs/operacao.md`.
4. **Segredos nunca passam pelo chat do Claude.** Pelo que a documentação do Claude Code diz, até
   comando digitado com `!` entra no contexto do modelo. Então:
   - a skill proíbe `cat` do `.env` e proíbe pedir senha ou chave no chat;
   - a senha do SMTP entra por **`infra/set-secret.sh SMTP_PASS`**, que a pessoa roda numa
     **segunda janela SSH** (digitação oculta). O Claude explica como abrir a janela e depois só
     confere que o valor existe (`set-secret.sh --check SMTP_PASS`, sem mostrar);
   - as chaves de IA e o WhatsApp entram só pela tela do app, como hoje.
5. **`install.sh` sem perguntas**:
   - aceita `--domain`, `--acme-email`, `--smtp-host/port/user/from` (sem a senha);
   - aceita `--check`;
   - escreve linhas de etapa (`==> [3/7] Construindo…`), para o Claude saber onde parou;
   - pode rodar de novo sem estragar nada (já pode hoje);
   - o modo com perguntas continua para quem não usa o Claude.
6. **`CLAUDE.md`**: uma linha no topo, "numa VPS, para instalar ou operar, use as skills
   `instalar-vendzen` / `operar-vendzen`". O `CLAUDE.md` de desenvolvimento é carregado também na
   VPS, e sem essa linha o Claude poderia seguir comandos de dev (`pnpm db:start`).

## Parte C — Imagens prontas (decisão 1)
Hoje a VPS **compila** o app: cerca de 15 a 20 minutos e pico de memória. Com o Claude rodando junto,
uma VPS de 4 GB pode ficar sem memória.

Proposta:
- um GitHub Actions publica as imagens `web` e `worker` no **GHCR** a cada versão (tag `v1.2.3`), de
  graça para repositório público;
- o `install.sh` e o `update.sh` **baixam** a imagem da versão em vez de compilar;
- compilar na VPS continua possível (`--build`).

Ganho: a instalação cai para uns 5 minutos e não depende do tamanho da VPS. O mesmo workflow roda
lint, typecheck e testes unitários a cada push, o que um projeto aberto precisa ter.

## Testes
- `shellcheck` em todos os `.sh` (no CI).
- Smoke local como na 5c (projeto `vendzen-smoke`, porta 8443). Ele cobre:
  - o `install.sh --check`;
  - o modo sem perguntas;
  - o `set-secret.sh`;
  - o cadastro fechado: a segunda conta não cria empresa, e entrar por convite funciona.
- Testes do app: o E2E do cadastro fechado e o teste de banco da RPC de criar empresa.
- **Teste de verdade:** você numa VPS limpa, seguindo só o README. Isso substitui a parte B do roteiro
  da 5c. O roteiro `docs/fases/fase-5d-verificacao.md` lista o que conferir.

## Decisões que preciso de você
1. **Imagens prontas no GHCR** (Parte C)? Recomendo sim.
2. **Cadastro fechado por padrão** na instalação própria (só a primeira conta cria empresa)?
   Recomendo sim. Sem isso, quem achar o seu domínio cria uma empresa no seu servidor.
3. **Seu e-mail nos commits.** Ao abrir o repositório, ele fica visível nos 8 commits. Opções:
   - deixar como está;
   - reescrever o autor dos 8 commits para o e-mail anônimo do GitHub (`…@users.noreply.github.com`)
     antes de abrir. Isso exige `push --force` no main, e só faz sentido agora, enquanto o
     repositório é só seu.

   Em qualquer caso, os próximos commits passam a usar o anônimo.

## Fora desta fase
- Atualizar pela tela do `/admin` (spec): fica para a Fase 10.
- Instalador para outras distribuições além do Ubuntu.
- Tradução do README para inglês.
