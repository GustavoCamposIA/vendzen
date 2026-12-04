-- Fase 6 · Provedores de IA abertos (ADR 0028): configuração do provedor personalizado e preços
-- de OpenAI e Gemini. Compatível com o código anterior (colunas novas com nulo permitido).

-- -----------------------------------------------------------------------------
-- Provedor personalizado (provider = 'custom')
-- -----------------------------------------------------------------------------
alter table public.ai_provider_credentials
  -- Preset de onde veio: openrouter, deepseek, groq, mistral, xai ou outro (endereço digitado).
  add column preset text check (preset is null or preset ~ '^[a-z0-9_-]{1,40}$'),
  -- Endereço base da API. Só https, sem usuário/senha; o servidor ainda confere o DNS a cada chamada.
  add column base_url text check (base_url is null or (char_length(base_url) <= 300
                                  and base_url ~ '^https://[^/@\s]+(/[^\s]*)?$')),
  -- Protocolo falado pelo endereço: Chat Completions (openai) ou Messages (anthropic).
  add column api_protocol text check (api_protocol is null or api_protocol in ('openai', 'anthropic')),
  -- Modelos que o provedor devolveu na conferência da chave (só o worker grava).
  add column model_ids text[] check (model_ids is null or cardinality(model_ids) <= 500),
  add constraint ai_credentials_custom_config check (
    case when provider = 'custom'
      then preset is not null and base_url is not null and api_protocol is not null
      else preset is null and base_url is null and api_protocol is null
    end
  );

-- Endereço novo também volta a "não verificada" e é conferido de novo.
create or replace function app.ai_credential_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.api_key_enc is distinct from old.api_key_enc
     or new.base_url is distinct from old.base_url or new.api_protocol is distinct from old.api_protocol then
    new.status := 'unchecked';
    new.status_detail := null;
    new.checked_at := null;
    new.model_ids := null;
  end if;
  return new;
end $$;

create or replace function app.ai_credential_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.api_key_enc is distinct from old.api_key_enc
     or new.base_url is distinct from old.base_url or new.api_protocol is distinct from old.api_protocol then
    perform app.enqueue_job(new.organization_id, 'ai.credential_check', jsonb_build_object('credential_id', new.id),
                            'ai.credential_check:' || new.id);
  end if;
  return null;
end $$;

drop trigger ai_credential_after_write on public.ai_provider_credentials;
create trigger ai_credential_after_write after insert or update of api_key_enc, base_url, api_protocol
  on public.ai_provider_credentials
  for each row execute function app.ai_credential_after_write();

-- A tela lê as quatro; cria com preset/endereço/protocolo. Trocar o endereço = cadastrar outra chave.
-- api_key_enc continua sem grant de leitura.
grant select (preset, base_url, api_protocol, model_ids) on public.ai_provider_credentials to authenticated;
grant insert (preset, base_url, api_protocol) on public.ai_provider_credentials to authenticated;

-- -----------------------------------------------------------------------------
-- Preços oficiais conferidos em 2026-12-03 (micro-dólares por milhão de tokens).
-- OpenAI e Gemini não cobram a gravação do cache: vale o preço da entrada.
-- O provedor personalizado não tem preço: custo "não medido", fora do orçamento.
-- -----------------------------------------------------------------------------
insert into public.ai_pricing (provider, model, input_per_mtok_micros, output_per_mtok_micros,
                               cache_read_per_mtok_micros, cache_write_per_mtok_micros, effective_from) values
  ('openai', 'gpt-6.2-astra', 8000000, 40000000, 400000, 8000000, '2026-01-01'),
  ('openai', 'gpt-6.2-sol', 2000000, 10000000, 100000, 2000000, '2026-01-01'),
  ('openai', 'gpt-6.1-terra', 1000000, 5000000, 50000, 1000000, '2026-01-01'),
  ('openai', 'gpt-6-luna', 100000, 500000, 10000, 100000, '2026-01-01'),
  ('gemini', 'gemini-4-carbon', 4000000, 20000000, 200000, 4000000, '2026-01-01'),
  ('gemini', 'gemini-4-neon', 3000000, 15000000, 150000, 3000000, '2026-01-01'),
  ('gemini', 'gemini-4-hydrogen', 1500000, 7500000, 75000, 1500000, '2026-01-01'),
  -- Preço promocional até 31/12/2026; a partir de 2027 dobra.
  ('gemini', 'gemini-3.8-flash', 750000, 3750000, 75000, 750000, '2026-01-01'),
  ('gemini', 'gemini-3.8-flash', 1500000, 7500000, 150000, 1500000, '2027-01-01'),
  ('gemini', 'gemini-3.5-flash-lite', 300000, 2500000, 30000, 300000, '2026-01-01')
on conflict (provider, model, effective_from) do nothing;
