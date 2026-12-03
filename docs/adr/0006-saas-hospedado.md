# ADR 0006 — Distribuição: SaaS hospedado pelo dono

- Status: aceito (2026-12-02)

## Decisão
O Vendzen roda como **SaaS multi-tenant numa instalação do dono**. Consequências sobre a spec:
- Cadastro self-service: qualquer pessoa cria conta e organização (com limites anti-abuso).
- `/admin` (platform admin) e billing do próprio SaaS sobem de prioridade (billing entra antes da Fase 10).
- O "instalador de 1 comando" vira **deploy interno** reprodutível (compose + script); atualização pela tela fica só para o platform admin.
- Isolamento entre tenants e limites por tenant (orçamento de IA, envios, armazenamento) são críticos desde o início.
- Platform admins são concedidos por script (`pnpm admin:grant <email>`), nunca pela UI pública.
