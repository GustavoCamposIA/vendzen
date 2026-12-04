# ADR 0029 — Instalação: Claude Code oficial + prompt do README

- Status: aceito (2026-12-04). Revê o item 3 da [0026](0026-codigo-aberto-instalacao-propria.md)
  (`infra/bootstrap.sh` como comando único).

## Contexto
O README mandava colar um `curl … bootstrap.sh | sudo bash` que baixava o Vendzen e instalava o
Claude Code de uma vez. Quem instala não sabia o que aquele script fazia, e o passo "abra o Claude e
escreva *quero instalar o Vendzen*" dependia de o Claude estar aberto na pasta certa para achar a skill.

## Decisão
1. O README tem quatro passos: entrar na VPS, instalar o Claude Code pelo **instalador oficial da
   Anthropic** (`curl -fsSL https://claude.ai/install.sh | bash`), abrir o Claude em `/opt/vendzen` e
   colar um **prompt completo** com o link do repositório.
2. O prompt manda o Claude clonar o repositório em `/opt/vendzen/app` e ler e seguir
   `.claude/skills/instalar-vendzen/SKILL.md`. Também repete as regras que valem desde o primeiro minuto
   (uma pergunta por vez, nunca segredo no chat, nunca abrir o `.env`, perguntar antes de parar algo).
3. O que o `bootstrap.sh` fazia (conferir Ubuntu e root, instalar o git, clonar, criar a swap) passa para
   o passo 0 da skill. O `infra/bootstrap.sh` sai do repositório.

## Consequências
- Um caminho só, visível: a pessoa vê o instalador oficial e o prompt antes de rodar.
- O Claude da instalação abre em `/opt/vendzen`, onde os roteiros não carregam sozinhos: por isso o prompt
  manda ler o arquivo da skill. Para manutenção, o Claude abre em `/opt/vendzen/app` (carrega as skills).
- Mudou o prompt, o instalador ou a skill? Os três andam juntos (README, `docs/operacao.md` e a skill).
