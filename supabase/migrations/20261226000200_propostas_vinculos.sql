-- =============================================================================
-- Fase 14 · correção (ADR 0045): apagar um lead ou um item do catálogo põe `null` na proposta/item
-- (FK `on delete set null`). O guard recusava quando a proposta já tinha saído do rascunho, e o
-- lead (ou o item) não podia ser apagado. Agora tirar o vínculo passa; trocar por outro continua
-- só no rascunho.
-- =============================================================================

create or replace function app.proposal_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Apagamento LGPD troca o texto de qualquer proposta (fora da máquina de status).
  if current_setting('app.lgpd_erasure', true) = 'on' then
    return new;
  end if;
  if new.number <> old.number or new.contact_id <> old.contact_id or new.created_by is distinct from old.created_by then
    raise exception 'Número, contato e autor da proposta não mudam.' using errcode = 'P0001', hint = 'proposal_locked';
  end if;
  if old.status <> 'rascunho' and new.status = old.status and (
       new.title <> old.title or new.notes <> old.notes or new.discount_cents <> old.discount_cents
       or new.valid_until is distinct from old.valid_until
       or (new.lead_id is distinct from old.lead_id and new.lead_id is not null)
       or new.currency <> old.currency
       or ((new.subtotal_cents <> old.subtotal_cents or new.total_cents <> old.total_cents)
           and current_setting('app.proposal_recalc', true) is distinct from 'on')) then
    raise exception 'Só o rascunho da proposta pode ser editado. Volte para rascunho antes.' using errcode = 'P0001', hint = 'proposal_locked';
  end if;
  if new.status <> old.status then
    if not ((old.status = 'rascunho' and new.status = 'enviada')
         or (old.status = 'enviada' and new.status in ('aceita', 'recusada', 'expirada', 'rascunho'))) then
      raise exception 'A proposta não pode passar de % para %.', old.status, new.status using errcode = 'P0001', hint = 'proposal_status';
    end if;
    if new.status = 'enviada' then
      if not exists (select 1 from public.proposal_items i where i.proposal_id = new.id) then
        raise exception 'Adicione ao menos um item antes de enviar.' using errcode = 'P0001', hint = 'proposal_empty';
      end if;
      new.sent_at := coalesce(new.sent_at, now());
    end if;
    if new.status in ('aceita', 'recusada', 'expirada') then new.decided_at := now(); end if;
    if new.status = 'rascunho' then
      new.sent_at := null;
      new.viewed_at := null;
    end if;
  end if;
  -- Total sempre coerente com o desconto.
  new.total_cents := greatest(new.subtotal_cents - new.discount_cents, 0);
  return new;
end $$;
create or replace function app.proposal_items_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  pid uuid := coalesce(new.proposal_id, old.proposal_id);
  st text;
begin
  -- Item do catálogo apagado (FK set null): só some o vínculo, o texto e o preço copiados ficam.
  -- (total_cents é gerada: no BEFORE ainda vem nula.)
  if tg_op = 'UPDATE' and new.catalog_item_id is null and old.catalog_item_id is not null
     and (to_jsonb(new) - array['catalog_item_id', 'total_cents', 'updated_at']) = (to_jsonb(old) - array['catalog_item_id', 'total_cents', 'updated_at']) then
    return new;
  end if;
  select p.status into st from public.proposals p where p.id = pid;
  if st is not null and st <> 'rascunho' then
    raise exception 'Só o rascunho da proposta pode ser editado. Volte para rascunho antes.' using errcode = 'P0001', hint = 'proposal_locked';
  end if;
  if tg_op = 'UPDATE' and new.proposal_id <> old.proposal_id then
    raise exception 'O item não muda de proposta.' using errcode = 'P0001', hint = 'proposal_locked';
  end if;
  return coalesce(new, old);
end $$;
