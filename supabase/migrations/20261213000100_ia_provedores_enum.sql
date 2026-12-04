-- Fase 6 · Provedores de IA abertos (ADR 0028). Valores novos do enum numa migration própria
-- (não podem ser usados na mesma transação em que são criados); colunas e preços vêm na seguinte.
--   gemini: Google Gemini pelo endpoint compatível com a OpenAI;
--   custom: intermediários (OpenRouter, DeepSeek, Groq, Mistral, xAI) e endereço personalizado.
alter type public.ai_provider add value if not exists 'gemini' after 'openai';
alter type public.ai_provider add value if not exists 'custom' after 'gemini';
