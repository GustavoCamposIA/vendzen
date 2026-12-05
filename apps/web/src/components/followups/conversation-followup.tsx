import { ActionForm, SelectField, SubmitButton } from "@/components/form";
import { formatDateTime } from "@/lib/datetime";
import type { ConversationFollowup } from "@/server/services/followups";
import { startFollowupAction, stopFollowupAction } from "@/app/(app)/ia/follow-ups/actions";

/** Seção "Follow-up" do painel da conversa: o que está em andamento ou iniciar um fluxo manual. */
export function ConversationFollowupPanel({ conversationId, data, timezone, disabled }: { conversationId: string; data: ConversationFollowup; timezone: string; disabled?: boolean }) {
  const cur = data.current;
  return (
    <section className="bg-card ring-border/70 mt-3 grid gap-2 rounded-xl p-3 shadow-sm ring-1" aria-labelledby="panel-followup">
      <h3 id="panel-followup" className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
        Follow-up
      </h3>
      {cur ? (
        <div className="grid gap-2 rounded-md border p-2">
          <p>
            <span className="font-medium">{cur.flow_name}</span>
            <span className="text-muted-foreground block text-xs">
              Passo {Math.min(cur.current_step + 1, cur.total_steps)} de {cur.total_steps}
              {cur.next_at ? ` · próximo ${formatDateTime(cur.next_at, timezone)}` : ""}
            </span>
          </p>
          <p className="text-muted-foreground text-xs">Para sozinho se o cliente responder.</p>
          <ActionForm action={stopFollowupAction} toastErrors>
            <input type="hidden" name="id" value={cur.id} />
            <input type="hidden" name="conversation_id" value={conversationId} />
            <SubmitButton size="sm" variant="outline" pendingLabel="Parando…">
              Parar follow-up
            </SubmitButton>
          </ActionForm>
        </div>
      ) : data.manualFlows.length && !disabled ? (
        <ActionForm action={startFollowupAction} toastErrors className="grid gap-2">
          <input type="hidden" name="conversation_id" value={conversationId} />
          <SelectField label="Fluxo" name="flow_id" options={data.manualFlows.map((f) => ({ value: f.id, label: f.name }))} />
          <SubmitButton size="sm" variant="outline" pendingLabel="Iniciando…">
            Iniciar follow-up
          </SubmitButton>
        </ActionForm>
      ) : (
        <p className="text-muted-foreground">{data.manualFlows.length ? "Indisponível para este contato." : "Nenhum fluxo manual ativo."}</p>
      )}
    </section>
  );
}
