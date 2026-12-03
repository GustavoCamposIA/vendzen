# ADR 0020 — AIsa como segundo provedor (Claude via intermediário compatível)

- Status: aceito (2026-12-03), complemento da Fase 4a.

## Contexto
A ADR 0016 pôs a chave de IA por empresa, só da Anthropic. O dono precisava testar com uma chave do AIsa (aisa.one) enquanto os créditos de API da conta Anthropic não estavam disponíveis. O AIsa expõe os mesmos modelos Claude (`claude-sonnet-5-5`, `claude-haiku-5-5`, …) num endpoint compatível com a API de mensagens da Anthropic.

## Decisão
1. **Novo valor `aisa` no enum `ai_provider`**, com o mesmo SDK oficial (`@anthropic-ai/sdk`) apontado para `https://api.aisa.one` e autenticação `Authorization: Bearer` (`createAisaProvider` em `@vendzen/ai`). O `baseURL` da Anthropic também passa a ser fixo no código, para a variável `ANTHROPIC_BASE_URL` do ambiente nunca desviar as chamadas.
2. **Várias chaves por empresa, uma em uso**: a tela lista as chaves, cada uma com provedor e status; "Usar esta" troca a finalidade `conversa` (`ai_purpose_bindings`). Salvar uma chave já a coloca em uso; salvar de novo no mesmo provedor substitui a anterior.
3. **Verificar a chave inclui uma chamada mínima** (`claude-haiku-5-5`, `max_tokens: 16`), além de listar os modelos, para detectar conta sem crédito antes da primeira conversa. O custo dessa chamada (frações de centavo) não entra em `llm_calls`.
4. **Falta de crédito vira erro `billing`** (HTTP 402 ou mensagem de saldo insuficiente, nos dois provedores): não tenta de novo, a conversa passa para humano e nasce o alerta `credential_invalid` com o motivo ("Sem crédito na conta da …").
5. **Preço**: linhas de `ai_pricing` para `aisa` com os valores da Anthropic (ADR 0019), como **estimativa**. O AIsa não publica tabela por token compatível; o valor real fica no painel dele. A tela de Uso avisa isso.

## Consequências
- Com o AIsa, as conversas dos clientes passam por um terceiro antes da Anthropic. Para LGPD, a empresa precisa aceitar esse operador a mais; a tela de chave avisa. Retenção de dados do AIsa não está documentada.
- Ferramentas (tool use) e cache de prompt dependem de o AIsa repassar os campos da API. Não está documentado: conferir num turno real (execução com ferramenta e "cache lido" > 0 a partir do 2º turno).
- O orçamento (ADR 0019) com o AIsa é aproximado. Se o preço real divergir, ajustar as linhas `aisa` de `ai_pricing`.
- Outros intermediários compatíveis entram do mesmo jeito: valor no enum, `baseURL` e forma de autenticação.
