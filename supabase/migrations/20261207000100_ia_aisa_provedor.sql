-- Fase 4a · AIsa como provedor de IA (ADR 0020): intermediário compatível com a API da
-- Anthropic. O valor novo do enum fica numa migration própria (não pode ser usado na
-- mesma transação em que é criado); os preços vêm na seguinte.
alter type public.ai_provider add value if not exists 'aisa' after 'anthropic';
