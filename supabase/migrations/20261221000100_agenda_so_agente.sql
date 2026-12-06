-- =============================================================================
-- Vendzen — Fase 8d: agendamento só pelo agente (ADR 0040)
--
-- Cada tipo de reunião pode desligar a página pública /agendar/{empresa}/{tipo}. Desligada, só
-- o agente de IA (ferramentas ver_horarios/agendar_reuniao/remarcar_reuniao) e a equipe marcam;
-- o link do e-mail continua servindo para cancelar, mas remarcar volta para o WhatsApp.
-- Default true: nada muda para quem já usa. Compatível com o código anterior (coluna nova com
-- default; o código antigo simplesmente a ignora).
-- =============================================================================

alter table public.booking_event_types
  add column public_page boolean not null default true;

grant insert (public_page), update (public_page) on public.booking_event_types to authenticated;
