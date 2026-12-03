-- Vendzen (ADR 0024/0025) — só para o restore.sh, DEPOIS do pg_restore.
-- Um backup anterior a um apagamento LGPD traz o dado do titular de volta. O restore.sh anota os
-- apagamentos concluídos do banco que vai ser substituído (tabela temporária `erased`) e aqui,
-- para cada contato que voltou sem `erased_at`, cria (ou reaproveita) uma solicitação "apagar"
-- já aprovada e enfileira o `lgpd.erase`. O worker apaga de novo banco e Storage, com recibo.
do $$
declare
  e record;
  rid uuid;
  n int := 0;
  note text;
begin
  for e in
    select x.org, x.contact, x.req, x.done_at
      from erased x
      join public.contacts c on c.organization_id = x.org and c.id = x.contact
     where c.erased_at is null
  loop
    note := format('Reaplicado depois da restauração de um backup (solicitação original %s, concluída em %s).',
                   e.req, to_char(e.done_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI "UTC"'));
    select r.id into rid
      from public.lgpd_requests r
     where r.organization_id = e.org and r.contact_id = e.contact and r.kind = 'apagar'
       and r.status in ('aberta', 'aprovada', 'executando', 'erro')
     limit 1;
    if rid is null then
      insert into public.lgpd_requests (organization_id, contact_id, kind, channel, description, status, decided_at)
      values (e.org, e.contact, 'apagar', 'outro', note, 'aprovada', now())
      returning id into rid;
    else
      update public.lgpd_requests
         set status = 'aprovada', decided_at = coalesce(decided_at, now()), error = null,
             completion_note = note
       where id = rid;
    end if;
    perform app.enqueue_job(e.org, 'lgpd.erase', jsonb_build_object('request_id', rid), 'lgpd:reaplicar:' || rid);
    n := n + 1;
  end loop;
  raise notice 'apagamentos LGPD reaplicados: %', n;
end
$$;
