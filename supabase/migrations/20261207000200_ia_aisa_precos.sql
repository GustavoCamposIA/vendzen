-- Preços do AIsa (ADR 0020). O AIsa não publica a tabela na documentação: usamos a da
-- Anthropic como estimativa. O valor cobrado de verdade fica no painel do AIsa; o
-- orçamento do Leadify segue esta estimativa. Atualize quando conferir em aisa.one/models.
insert into public.ai_pricing (provider, model, input_per_mtok_micros, output_per_mtok_micros,
                               cache_read_per_mtok_micros, cache_write_per_mtok_micros, effective_from) values
  ('aisa', 'claude-sonnet-5-5', 2000000, 10000000, 100000, 2500000, '2026-01-01'),
  ('aisa', 'claude-opus-5-5', 4000000, 20000000, 200000, 5000000, '2026-01-01'),
  ('aisa', 'claude-haiku-5-5', 100000, 500000, 10000, 125000, '2026-01-01')
on conflict (provider, model, effective_from) do nothing;
