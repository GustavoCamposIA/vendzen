# ADR 0048 — Servidor MCP

Data: 2026-12-14 · Fase 17 · Status: aceita (roteiro aprovado em [02-roteiro.md](../02-roteiro.md))

## Contexto
A spec (§6) pede o CRM exposto como ferramentas MCP em `/api/mcp`, por API token, com o mesmo RBAC.
A API REST (`/api/v1`) já tem tokens `tok_…` com teto de papel, rate limit, `actor_kind='api_token'`
e auditoria por trigger. Faltava a porta que Claude Code, Claude Desktop e outros agentes falam.

## Decisão
- **Transporte**: HTTP "streamable" **sem sessão** e **sem SSE**: cada `POST /api/mcp` é uma mensagem
  JSON-RPC e a resposta vem em JSON. GET/DELETE = 405. Versões aceitas em `MCP_PROTOCOL_VERSIONS`
  (`@vendzen/core`, `mcp.ts`); o cabeçalho `MCP-Protocol-Version` desconhecido = 400. Sem lote.
- **Autenticação só por `Authorization: Bearer tok_…`** (`authenticateToken`): o cookie de sessão não
  vale, para uma página aberta no navegador não usar o MCP em nome de quem está logado. Header
  `Origin` de outro site = 403 (DNS rebinding). Mesmo rate limit e `daily_request_limit` da API.
- **Ferramentas = os serviços da API**: `runMcpTool` (`server/mcp/tools.ts`) chama `listContacts`,
  `moveLead`, `sendMessage`… com o `ctx` do token. A RLS (carteira, setores), o teto do token, a
  auditoria por trigger, a fila do WhatsApp com anti-ban e STOP valem igual à tela. Nenhuma regra nova.
- **Catálogo** (`MCP_TOOLS`): 18 ferramentas, cada uma com a permissão da rota REST equivalente;
  `tools/list` mostra só as que o papel pode (`mcpToolsFor`) e `tools/call` reconfere. Nomes em
  português e snake_case, como as do agente (`buscar_contatos`, `mover_lead`, `enviar_mensagem`…),
  em vez do `crm_*` da spec. Anotações `readOnlyHint`/`openWorldHint` para o cliente pedir confirmação.
- **Erros**: argumento inválido ou regra de negócio voltam como **resultado** com `isError: true`
  (o modelo lê e corrige); método desconhecido, ferramenta sem permissão e JSON quebrado são erros
  do protocolo. Erro inesperado: log com `scrub`, texto genérico.
- **Tela**: Configurações → API tokens mostra o endereço e o comando do Claude Code.

## Consequências
- Cliente que só conecta por OAuth (conectores do claude.ai) ainda não liga: fica para depois.
- Ferramentas de escrita não têm `Idempotency-Key` (o MCP não tem onde mandar); um cliente que
  repete a chamada pode criar duas tarefas. Leitura e mover/anotar são seguras de repetir.
- O resto da lista da spec (agenda com horários, propostas, follow-up, automações, administrar
  agentes, MCP por agente) entra por demanda, sempre como serviço existente + linha no catálogo.
