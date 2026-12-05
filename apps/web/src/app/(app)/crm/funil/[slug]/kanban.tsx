"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { RealtimeRefresh } from "@/components/realtime";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { BotIcon, CalendarClockIcon, GripVerticalIcon, UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SELECT_CLASS } from "@/components/form";
import { TagList, colorOf, money } from "@/components/crm/ui";
import { dueState, formatDateTime, formatRelativeDays } from "@/lib/datetime";
import type { BoardLead, BoardStage } from "@/server/services/pipelines";
import { moveLeadAction } from "../../actions";

type Props = {
  stages: BoardStage[];
  leads: BoardLead[];
  lossReasons: Array<{ id: string; name: string }>;
  vocabulary: { lead_singular: string; lead_plural: string; won: string; lost: string };
  canWrite: boolean;
  currency: string;
  timezone: string;
  tagColors: Record<string, string>;
};

type Columns = Record<string, string[]>;
type PendingMove = { leadId: string; stageId: string; prev: string | null; next: string | null };

const STAGE_PREFIX = "stage:";

/**
 * Teclado: ←/→ pulam para a coluna vizinha (pela geometria das colunas); ↑/↓ seguem o
 * padrão do dnd-kit. O padrão também trata como "à direita" um card da mesma coluna
 * com 1–2 px de diferença na borda, e a primeira seta só reordenava.
 */
const kanbanKeyboardCoordinates: KeyboardCoordinateGetter = (event, args) => {
  const { collisionRect, droppableRects, droppableContainers } = args.context;
  if ((event.code === "ArrowRight" || event.code === "ArrowLeft") && collisionRect) {
    event.preventDefault();
    const cols = droppableContainers
      .getEnabled()
      .filter((c) => String(c.id).startsWith(STAGE_PREFIX))
      .map((c) => droppableRects.get(c.id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .sort((a, b) => a.left - b.left);
    const center = collisionRect.left + collisionRect.width / 2;
    const current = cols.findIndex((r) => center >= r.left && center <= r.right);
    const target = current < 0 ? undefined : cols[current + (event.code === "ArrowRight" ? 1 : -1)];
    if (!target) return undefined;
    return { x: target.left + (target.width - collisionRect.width) / 2, y: target.top };
  }
  return sortableKeyboardCoordinates(event, args);
};

function group(stages: BoardStage[], leads: BoardLead[]): Columns {
  const cols: Columns = Object.fromEntries(stages.map((s) => [s.id, [] as string[]]));
  for (const l of leads) cols[l.stage_id]?.push(l.id);
  return cols;
}

export function Kanban({ stages, leads, lossReasons, vocabulary, canWrite, currency, timezone, tagColors }: Props) {
  const router = useRouter();
  const [columns, setColumns] = useState<Columns>(() => group(stages, leads));
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pendingLost, setPendingLost] = useState<PendingMove | null>(null);
  const [, startTransition] = useTransition();
  const origin = useRef<{ stage: string; index: number } | null>(null);
  const dragging = activeId !== null || pendingLost !== null;

  const byId = useMemo(() => new Map(leads.map((l) => [l.id, l])), [leads]);
  const stageById = useMemo(() => new Map(stages.map((s) => [s.id, s])), [stages]);

  // Dados novos do servidor (refresh) substituem o estado local quando não há arraste
  // (ajuste de estado durante a renderização, sem efeito).
  const [source, setSource] = useState({ stages, leads });
  if (!dragging && (source.stages !== stages || source.leads !== leads)) {
    setSource({ stages, leads });
    setColumns(group(stages, leads));
  }

  // Tempo real por sinais (ADR 0011); o polling de 5 min e o foco são só rede de segurança.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible" && !dragging) router.refresh();
    };
    const timer = setInterval(refresh, 5 * 60_000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [router, dragging]);

  // id estável: o contador interno do dnd-kit diverge entre servidor e cliente (hydration).
  const dndId = useId();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: kanbanKeyboardCoordinates }),
  );

  const findStage = useCallback(
    (id: string): string | undefined =>
      id.startsWith(STAGE_PREFIX) ? id.slice(STAGE_PREFIX.length) : Object.keys(columns).find((k) => columns[k]!.includes(id)),
    [columns],
  );

  const revert = () => setColumns(group(stages, leads));

  function commit(move: PendingMove, lost?: { reason: string; note: string }) {
    startTransition(async () => {
      const res = await moveLeadAction(move.leadId, {
        stage_id: move.stageId,
        prev_id: move.prev,
        next_id: move.next,
        lost_reason_id: lost?.reason ?? null,
        lost_reason_note: lost?.note || null,
      });
      if (!res.ok) {
        toast.error(res.error ?? "Não foi possível mover.");
        revert();
      } else if (res.data?.status === "won") {
        toast.success(`${vocabulary.won}! 🎉`);
      }
      router.refresh();
    });
  }

  function onDragStart(e: DragStartEvent) {
    const id = String(e.active.id);
    const stage = findStage(id);
    origin.current = stage ? { stage, index: columns[stage]!.indexOf(id) } : null;
    setActiveId(id);
  }

  function onDragOver({ active, over }: DragOverEvent) {
    if (!over) return;
    const id = String(active.id);
    const from = findStage(id);
    const to = findStage(String(over.id));
    if (!from || !to || from === to) return;
    setColumns((prev) => {
      const source = prev[from]!.filter((x) => x !== id);
      const target = [...prev[to]!];
      const overIndex = String(over.id).startsWith(STAGE_PREFIX) ? target.length : target.indexOf(String(over.id));
      const below =
        over.rect && active.rect.current.translated ? active.rect.current.translated.top > over.rect.top + over.rect.height / 2 : false;
      const index = overIndex < 0 ? target.length : overIndex + (below ? 1 : 0);
      target.splice(index, 0, id);
      return { ...prev, [from]: source, [to]: target };
    });
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    const id = String(active.id);
    setActiveId(null);
    const start = origin.current;
    origin.current = null;
    if (!over || !start) return revert();
    const to = findStage(String(over.id));
    if (!to) return revert();

    let list = columns[to]!;
    const overId = String(over.id);
    if (!overId.startsWith(STAGE_PREFIX) && overId !== id) {
      const oldIndex = list.indexOf(id);
      const newIndex = list.indexOf(overId);
      if (oldIndex >= 0 && newIndex >= 0) list = arrayMove(list, oldIndex, newIndex);
    }
    setColumns((prev) => ({ ...prev, [to]: list }));

    const index = list.indexOf(id);
    if (to === start.stage && index === start.index) return;
    const move: PendingMove = { leadId: id, stageId: to, prev: list[index - 1] ?? null, next: list[index + 1] ?? null };
    if (stageById.get(to)?.is_lost && to !== start.stage) {
      setPendingLost(move);
      return;
    }
    commit(move);
  }

  const announcements: Announcements = {
    onDragStart: ({ active }) => `Pegou ${byId.get(String(active.id))?.title ?? "o card"}.`,
    onDragOver: ({ active, over }) =>
      over ? `${byId.get(String(active.id))?.title ?? "Card"} sobre ${stageById.get(findStage(String(over.id)) ?? "")?.name ?? "etapa"}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? `${byId.get(String(active.id))?.title ?? "Card"} solto em ${stageById.get(findStage(String(over.id)) ?? "")?.name ?? "etapa"}.`
        : "Movimento cancelado.",
    onDragCancel: () => "Movimento cancelado.",
  };

  const totals = stages.map((s) => {
    const ids = columns[s.id] ?? [];
    const sum = ids.reduce((acc, id) => acc + Number(byId.get(id)?.value_cents ?? 0), 0);
    return { stage: s, count: ids.length, sum };
  });
  const openTotal = totals.filter((t) => !t.stage.is_won && !t.stage.is_lost).reduce((a, t) => a + t.sum, 0);
  const weighted = totals
    .filter((t) => !t.stage.is_won && !t.stage.is_lost)
    .reduce((a, t) => a + Math.round((t.sum * t.stage.win_probability) / 100), 0);
  const active = activeId ? byId.get(activeId) : null;

  return (
    <>
      <RealtimeRefresh kinds={["lead"]} paused={Boolean(dragging)} />
      <div className="text-muted-foreground flex flex-wrap gap-3 text-sm">
        <span className="bg-card shadow-card ring-border/80 flex items-center gap-2 rounded-xl px-4 py-2 ring-1">
          <span aria-hidden className="bg-primary size-2 rounded-full" />
          Em aberto: <strong className="text-foreground text-base tabular-nums">{money(openTotal, currency)}</strong>
        </span>
        <span className="bg-card shadow-card ring-border/80 flex items-center gap-2 rounded-xl px-4 py-2 ring-1" title="Soma de cada etapa × probabilidade de ganho">
          <span aria-hidden className="bg-chart-3 size-2 rounded-full" />
          Previsão ponderada: <strong className="text-foreground text-base tabular-nums">{money(weighted, currency)}</strong>
        </span>
      </div>
      <DndContext
        id={dndId}
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          setActiveId(null);
          origin.current = null;
          revert();
        }}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              "Para mover um card, pressione espaço ou enter, use as setas para escolher a posição e pressione espaço ou enter de novo. Esc cancela.",
          },
        }}
      >
        <div className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-4" role="list" aria-label={`Etapas do funil de ${vocabulary.lead_plural}`}>
          {totals.map(({ stage, count, sum }) => (
            <Column key={stage.id} stage={stage} count={count} sum={sum} currency={currency}>
              <SortableContext id={stage.id} items={columns[stage.id] ?? []} strategy={verticalListSortingStrategy}>
                {(columns[stage.id] ?? []).map((id) => {
                  const lead = byId.get(id);
                  return lead ? (
                    <SortableCard key={id} lead={lead} disabled={!canWrite} currency={currency} timezone={timezone} tagColors={tagColors} />
                  ) : null;
                })}
              </SortableContext>
            </Column>
          ))}
        </div>
        <DragOverlay>
          {active ? <Card lead={active} currency={currency} timezone={timezone} tagColors={tagColors} overlay /> : null}
        </DragOverlay>
      </DndContext>

      <LostReasonDialog
        open={pendingLost !== null}
        reasons={lossReasons}
        lostLabel={vocabulary.lost}
        onCancel={() => {
          setPendingLost(null);
          revert();
        }}
        onConfirm={(reason, note) => {
          if (pendingLost) commit(pendingLost, { reason, note });
          setPendingLost(null);
        }}
      />
    </>
  );
}

function Column({
  stage,
  count,
  sum,
  currency,
  children,
}: {
  stage: BoardStage;
  count: number;
  sum: number;
  currency: string;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `${STAGE_PREFIX}${stage.id}` });
  return (
    <section
      role="listitem"
      aria-label={`${stage.name}: ${count}`}
      className={`bg-card/60 ring-border/80 flex w-72 shrink-0 flex-col overflow-hidden rounded-2xl shadow-sm ring-1 backdrop-blur transition-shadow ${isOver ? "ring-primary/50 shadow-card-hover ring-2" : ""}`}
    >
      <div aria-hidden className={`h-1 ${colorOf(stage.color).dot}`} />
      <header className="bg-card/80 border-b px-3 py-2.5">
        <div className="flex items-center gap-2">
          <span className={`size-2 rounded-full ${colorOf(stage.color).dot}`} aria-hidden />
          <h2 className="truncate text-sm font-semibold">{stage.name}</h2>
          <span className="bg-muted text-muted-foreground ml-auto rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums">{count}</span>
        </div>
        <p className="text-muted-foreground mt-0.5 text-xs tabular-nums">
          {money(sum, currency)}
          {!stage.is_won && !stage.is_lost ? ` · ${stage.win_probability}%` : ""}
        </p>
      </header>
      <div ref={setNodeRef} className="flex min-h-24 flex-1 flex-col gap-2 p-2">
        {children}
      </div>
    </section>
  );
}

/**
 * Mouse/toque arrastam o card inteiro; o teclado usa a alça (botão "Mover …").
 * Assim o card não é um botão com um link dentro (nested-interactive) e o Enter
 * no link abre o lead em vez de pegar o card.
 */
function SortableCard(props: { lead: BoardLead; disabled: boolean; currency: string; timezone: string; tagColors: Record<string, string> }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: props.lead.id,
    disabled: props.disabled,
  });
  const handle = props.disabled ? null : (
    <button
      ref={setActivatorNodeRef}
      type="button"
      {...attributes}
      onKeyDown={listeners?.onKeyDown as React.KeyboardEventHandler<HTMLButtonElement> | undefined}
      aria-roledescription="alça de arraste"
      aria-label={`Mover ${props.lead.title}`}
      className="text-muted-foreground hover:text-foreground focus-visible:ring-ring -m-1 cursor-grab rounded p-1 focus-visible:ring-2 focus-visible:outline-none"
    >
      <GripVerticalIcon className="size-4" aria-hidden />
    </button>
  );
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={isDragging ? "opacity-40" : props.disabled ? undefined : "cursor-grab"}
      onPointerDown={listeners?.onPointerDown as React.PointerEventHandler<HTMLDivElement> | undefined}
    >
      <Card {...props} handle={handle} />
    </div>
  );
}

function Card({
  lead,
  currency,
  timezone,
  tagColors,
  overlay = false,
  handle = null,
}: {
  lead: BoardLead;
  currency: string;
  timezone: string;
  tagColors: Record<string, string>;
  overlay?: boolean;
  handle?: React.ReactNode;
}) {
  const due = dueState(lead.next_task_at, timezone);
  return (
    <article className={`bg-card border-border/70 hover:border-primary/30 hover:shadow-card rounded-xl border p-3 text-sm shadow-sm transition-shadow ${overlay ? "shadow-card-hover rotate-2" : ""}`}>
      <div className="flex items-start justify-between gap-2">
        <Link href={`/crm/leads/${lead.id}`} className="font-medium hover:underline" draggable={false}>
          {lead.title}
        </Link>
        {handle}
      </div>
      <p className="text-muted-foreground truncate text-xs">
        {lead.contact_name}
        {lead.company_name ? ` · ${lead.company_name}` : ""}
      </p>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-primary font-semibold tabular-nums">{money(lead.value_cents, lead.currency || currency)}</span>
        <span className="text-muted-foreground flex items-center gap-1 text-xs">
          <UserIcon className="size-3" aria-hidden />
          {lead.owner_name?.split(" ")[0] ?? "Sem dono"}
        </span>
      </div>
      {lead.tags.length ? (
        <div className="mt-2">
          <TagList tags={lead.tags} colors={tagColors} />
        </div>
      ) : null}
      <div className="text-muted-foreground mt-2 flex items-center gap-3 text-xs">
        <span title="Tempo na etapa">{formatRelativeDays(lead.stage_changed_at)}</span>
        {lead.next_task_at ? (
          <span
            className={`flex items-center gap-1 ${due === "overdue" ? "text-destructive font-medium" : due === "today" ? "text-amber-700 dark:text-amber-400" : ""}`}
            title="Próxima tarefa"
          >
            <CalendarClockIcon className="size-3" aria-hidden />
            {due === "overdue" ? "Atrasada" : formatDateTime(lead.next_task_at, timezone)}
          </span>
        ) : null}
        {lead.last_change_actor_kind === "ai_agent" ? (
          <span className="flex items-center gap-1" title="Última mudança feita pela IA">
            <BotIcon className="size-3" aria-hidden /> IA
          </span>
        ) : null}
      </div>
    </article>
  );
}

function LostReasonDialog({
  open,
  reasons,
  lostLabel,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  reasons: Array<{ id: string; name: string }>;
  lostLabel: string;
  onCancel: () => void;
  onConfirm: (reason: string, note: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onCancel() : undefined)}>
      <DialogContent>{open ? <LostReasonForm reasons={reasons} lostLabel={lostLabel} onCancel={onCancel} onConfirm={onConfirm} /> : null}</DialogContent>
    </Dialog>
  );
}

/** Montado a cada abertura: o estado começa limpo. */
function LostReasonForm({
  reasons,
  lostLabel,
  onCancel,
  onConfirm,
}: {
  reasons: Array<{ id: string; name: string }>;
  lostLabel: string;
  onCancel: () => void;
  onConfirm: (reason: string, note: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  return (
    <>
        <DialogHeader>
          <DialogTitle>Marcar como {lostLabel.toLowerCase()}</DialogTitle>
          <DialogDescription>O motivo ajuda a entender onde o funil perde negócios.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="lost-reason">Motivo</Label>
            <select id="lost-reason" className={SELECT_CLASS} value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Escolha…</option>
              {reasons.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="lost-note">Observação (opcional)</Label>
            <Textarea id="lost-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancelar
          </Button>
          <Button disabled={!reason} onClick={() => onConfirm(reason, note)}>
            Confirmar
          </Button>
        </DialogFooter>
    </>
  );
}
