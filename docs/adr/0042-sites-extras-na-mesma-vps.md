# ADR 0042 — Sites extras na mesma VPS

- Status: aceito (2026-12-08). Base: [ADR 0025](0025-producao-vps.md) (produção na VPS).

## Contexto
O dono quer rodar outro projeto (o Clientes no Zap, com o próprio compose) na mesma VPS do Vendzen. Só um
programa atende as portas 80/443, e hoje é o Caddy do Vendzen. Editar o `Caddyfile` na VPS deixaria o clone
sujo e quebraria o `update.sh` (`merge --ff-only`) e a tela de atualizações.

## Decisão
- O `Caddyfile` importa `/etc/caddy/sites/*.caddy`, montada de `/opt/vendzen/caddy-sites` (ao lado do app,
  fora do repositório; `VENDZEN_CADDY_SITES` muda o caminho). Pasta vazia ou inexistente = nada muda.
- O Caddy entra também na rede `vendzen_edge` (criada pelo compose do Vendzen). O outro projeto liga **só o
  Caddy dele** nessa rede (rede externa) e o arquivo `.caddy` dele faz `reverse_proxy` para esse Caddy. O
  HTTPS do domínio extra é emitido pelo Caddy do Vendzen (mesmo e-mail do `VENDZEN_TLS`).
- O Caddy do Vendzen roda com `admin off`: o outro projeto, ao gravar ou mudar o arquivo, reinicia o
  contêiner do Caddy (`docker restart`, ~1 s fora do ar).
- Nada além do Caddy fica nas duas redes: banco, Auth, Storage, WAHA e app de cada projeto continuam isolados.

## Consequências
- Restaurar um backup (`restore.sh`) ou parar o Vendzen também tira o site extra do ar durante a operação.
- Um arquivo `.caddy` inválido impede o Caddy do Vendzen de subir: quem grava o arquivo valida antes
  (`caddy validate` num contêiner descartável) e o manual diz como tirar o arquivo.
- O projeto extra precisa confiar no cabeçalho `X-Forwarded-For` do Caddy do Vendzen (`trusted_proxies`
  com as faixas privadas) para enxergar o IP de quem acessa.
