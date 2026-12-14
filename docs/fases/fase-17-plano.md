# Fase 17 — Servidor MCP (plano)

Status: **entregue** em 2026-12-14, sem aprovação por fase ([roteiro aprovado](../02-roteiro.md)).
Decisão: [ADR 0048](../adr/0048-servidor-mcp.md). Roteiro: [fase-17-verificacao.md](fase-17-verificacao.md).

Sem migration: usa os API tokens, o rate limit e a auditoria que já existem.

## Entregas
1. **Core** — `mcp.ts`: versões do protocolo, `parseJsonRpc`, catálogo `MCP_TOOLS` com permissões,
   `mcpToolsFor`, formato do resultado e do erro.
2. **Web** — `POST /api/mcp` (`initialize`, `ping`, `tools/list`, `tools/call`, notificações = 202),
   `authenticateToken` em `server/api.ts`, `server/mcp/tools.ts` (argumentos em português → serviços).
3. **Tela** — card "Conectar o Claude e outros agentes (MCP)" em Configurações → API tokens.

## Ferramentas
Contatos (buscar, ver, criar) · funis e leads (listar funis, listar leads, ver, criar, mover, anotar) ·
conversas (listar, ler, enviar mensagem) · tarefas (listar, criar) · agenda · catálogo · propostas ·
resultados do mês.

## Testes
- Core: `mcp.test.ts`. E2E: `mcp.spec.ts` (token pela tela, 401 sem token, lista por papel, leitor
  sem escrita, erro de argumento como resultado, gerente cria tarefa).
