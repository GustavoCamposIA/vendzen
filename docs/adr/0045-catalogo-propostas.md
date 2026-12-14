# ADR 0045 — Catálogo e propostas em PDF

Data: 2026-12-14 · Fase 14 · Status: aceita (roteiro aprovado em [02-roteiro.md](../02-roteiro.md))

## Contexto
A spec (§8, item 8) pede catálogo de produtos/procedimentos e propostas enviadas no WhatsApp. Hoje o
preço só existe no prompt do agente ou na cabeça da equipe, e a proposta sai em arquivo feito à mão.

## Decisão
- **Catálogo** (`catalog_items`): nome, descrição, tipo (serviço/produto), unidade, código opcional
  (único por empresa) e preço em centavos + moeda. Todos leem; só o gerente edita (`catalog.manage`).
- **Proposta** (`proposals` + `proposal_items`) para um contato, com lead opcional. Número por empresa
  (#1, #2…) por trigger com advisory lock. O item guarda descrição e preço **copiados** do catálogo
  (mudar o catálogo não muda proposta feita). Subtotal e total são do banco (soma dos itens menos o
  desconto); a tela nunca grava total nem status inicial (sem grant).
- **Máquina de status** no banco (`proposal_guard`): rascunho → enviada → aceita | recusada | expirada;
  enviada → rascunho para editar. Fora do rascunho nada muda de conteúdo. Vê a proposta quem vê o
  contato (carteira); atendente cria (`proposals.write`); rascunho apaga quem criou ou o gerente.
- **PDF** gerado no servidor com `pdf-lib` (fontes padrão, sem arquivo de fonte nem navegador headless):
  leve na VPS e sem dependência nativa. Texto passa por `pdfSafeText` (WinAnsi).
- **Envio** pelo WhatsApp = a mesma mensagem da inbox (`sendMessage` com o PDF anexado e o texto com o
  link): fila, anti-ban e STOP valem; vai na conversa mais recente do contato que a pessoa vê.
- **Link do cliente** `/proposta/{id}?t=` (HMAC `proposalViewToken`, sem coluna, em `PUBLIC_PREFIXES`):
  vê, baixa o PDF e aceita/recusa (rate limit por IP). Abrir marca `viewed_at`; abrir depois da
  validade grava `expirada`. Rascunho não aparece. Sem nome de quem criou.
- Aceitar/recusar avisa quem criou (aviso novo `proposta`) e toda troca de status vai para a linha do
  tempo do lead (`proposal_*`), por trigger.
- **Agente**: ferramenta ligável `ver_catalogo` (itens ativos que casam com a busca, sem acento, até 15)
  para responder preço sem inventar. O agente não cria nem envia proposta (fica com a equipe).

## Consequências
- LGPD: `app.erase_contact` embrulha `erase_contact_memoria` e troca título/observações/comentário das
  propostas do titular (o guard deixa passar em modo apagamento).
- Assinatura eletrônica, pagamento online e proposta criada pelo agente ficam fora.
