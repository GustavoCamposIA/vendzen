# ADR 0026 — Código aberto (MIT) e instalação própria guiada pelo Claude

- Status: aceito (2026-12-03), Fase 5d. Revê a [ADR 0006](0006-saas-hospedado.md).

## Contexto
A ADR 0006 fez do Leadify um SaaS que só o dono hospeda. Em 2026-12-03 o dono decidiu abrir o código
com licença MIT e permitir que qualquer pessoa instale o Leadify na própria VPS. Isso volta ao
princípio 5 da spec ("seus dados na sua VPS: instalação e atualização com 1 comando").

O público não é técnico. O `install.sh` da Fase 5c já instalava tudo, mas pressupunha alguém
confortável com SSH, DNS, SMTP e logs do Docker. A ideia do dono é a pessoa instalar o **Claude
Code** na VPS, pedir ajuda e ser guiada do começo ao fim.

## Decisão
1. **Licença MIT** e repositório público. O dono torna o repositório público no GitHub depois de
   revisar o README. Antes disso o histórico foi varrido: não há chave real, só as chaves falsas dos
   testes e os telefones fictícios do seed.
2. **Dois usos do mesmo código**, sem fork:
   - **instalação própria**: uma empresa (ou poucas) na VPS dela. É o padrão do instalador;
   - **SaaS**: como na ADR 0006.

   A diferença são duas chaves em `platform_settings`, que o admin muda em `/admin/configuracoes`:

   | Chave | Ligada | Desligada |
   |---|---|---|
   | `signup_enabled` | qualquer pessoa cria conta | só cria conta quem tem convite pendente para o e-mail, ou a primeira conta da instalação |
   | `org_creation_open` (nova) | qualquer conta cria empresa | só o platform admin cria empresa, ou a primeira conta enquanto não existe nenhuma |

   - A regra que protege os dados é a da empresa, **no banco**: `create_organization` recusa com
     `org_creation_closed`, e um lock serializa a "primeira empresa".
   - A do cadastro fica no app (`signUpAction`). O `/auth/v1/signup` do Auth continua público porque o
     convite depende dele, mas uma conta sem empresa não vê nada.
   - Isso corrige também um defeito antigo: com `signup_enabled` desligado, nem convidado conseguia
     criar conta, embora a tela do admin dissesse o contrário.
   - O `install.sh` desliga as duas chaves numa instalação nova, a menos que receba `--open-signup`.
3. **Instalação guiada pelo Claude Code**:
   - `infra/bootstrap.sh` é o comando único do README (`curl … | sudo bash`). Ele clona o repositório
     em `/opt/leadify/app`, cria a swap e instala o Claude Code pelo instalador oficial. Não instala o
     Leadify em si.
   - As skills do repositório `.claude/skills/instalar-leadify` e `.claude/skills/operar-leadify`
     levam o roteiro, o tom (leigo, uma pergunta por vez), a tabela de erros comuns e as regras de
     segurança. O `CLAUDE.md` abre com um aviso para o Claude da VPS não seguir os comandos de
     desenvolvimento.
   - **Segredos nunca passam pelo modelo.** Segundo a documentação do Claude Code, até comando com `!`
     entra no contexto. Por isso:
     - a senha do SMTP entra por `infra/set-env.sh --secret SMTP_PASS`, numa segunda janela SSH, e o
       Claude só confere com `--check`;
     - o Claude não lê o `.env`;
     - chaves de IA e WhatsApp continuam só na tela.
   - O `install.sh` ganhou:
     - `--check`, que confere a máquina sem mudar nada (OK/AVISO/FALHA);
     - parâmetros no lugar das perguntas;
     - etapas numeradas (`==> [n/8]`) e códigos de saída (2 conferência, 3 falta a senha do SMTP,
       4 app não saudável), para o Claude saber onde parou.
4. **Imagens prontas no GHCR.**
   - O CI publica `ghcr.io/<dono>/<repo>-{web,worker}:sha-<commit>` a cada commit verde do main (e
     `:vX.Y.Z` / `:latest` nas tags `v*`).
   - `install.sh` e `update.sh` usam a imagem do commit em uso (`infra/lib.sh`), então código,
     migrations e imagem andam juntos. Sem imagem (fork, VPS ARM, CI ainda rodando), compilam na VPS.
   - Instalar passa de 15 a 20 minutos para uns 5, e uma VPS de 4 GB não fica sem memória com o
     Claude rodando junto.
   - O rollback do `update.sh` volta para o commit e a imagem anteriores e limpa as imagens velhas.
5. O **CI** passa a rodar `shellcheck` nos scripts.
   - Ele estava vermelho desde a Fase 4a: o E2E roda a build de produção, que recusava o provedor de
     IA falso. Na máquina do dono o teste passava porque usava a chave AIsa real.
   - Agora o provedor falso aceita `LEADIFY_ALLOW_FAKE_AI=1`, definido **só** no
     `playwright.config.ts`.

## Consequências
- Quem instala precisa de uma conta paga do Claude (Pro ou superior) ou de uma chave da Console, mas
  só durante a instalação e a manutenção. O Leadify não depende do Claude Code para rodar.
- O código fica público, então a segurança não pode depender de segredo do código. Isso já era a
  regra: RLS, segredos no `.env` e chaves por empresa.
- O `SECURITY.md` define como reportar uma falha sem issue pública.
- Instalação própria não tem billing nem limites de SaaS. O que a ADR 0006 previa para o SaaS (billing,
  limites por tenant) continua valendo para quem rodar com cadastro aberto.
- Com o repositório público, as imagens no GHCR são públicas. Depois do primeiro push, confira em
  *Packages* que a visibilidade é pública; sem isso, o instalador cai no build local.
- O e-mail de autor dos commits antigos fica visível quando o repositório abrir. Reescrever o histórico
  (para o e-mail anônimo do GitHub) exige `push --force` e só faz sentido antes de abrir: fica a
  critério do dono.
- O nome "Leadify" já é usado por outras empresas de software. Fica registrado o risco de marca.
