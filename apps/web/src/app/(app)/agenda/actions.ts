"use server";

import { revalidatePath } from "next/cache";
import { questionsFromLines, readQuestions, uuidSchema } from "@vendzen/core";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import {
  cancelBooking,
  confirmBooking,
  createEventType,
  deleteEventType,
  disconnectGoogle,
  listEventTypes,
  rescheduleBooking,
  saveSchedule,
  setBookingOutcome,
  setEventTypeStatus,
  updateEventType,
} from "@/server/services/agenda";

function revalidateAgenda() {
  revalidatePath("/agenda", "layout");
}

// --- Reuniões ---------------------------------------------------------------

export async function cancelBookingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("calendar.own");
    await cancelBooking(ctx, str(form, "id") ?? "", str(form, "reason") ?? "");
    revalidateAgenda();
    return { ok: true, message: "Reunião cancelada. A pessoa recebe o aviso por e-mail." };
  });
}

export async function bookingOutcomeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("calendar.own");
    const outcome = str(form, "outcome") === "nao_compareceu" ? "nao_compareceu" : "realizada";
    await setBookingOutcome(ctx, str(form, "id") ?? "", outcome);
    revalidateAgenda();
    return { ok: true, message: outcome === "realizada" ? "Marcada como realizada." : "Marcada como não compareceu." };
  });
}

export async function confirmBookingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("calendar.own");
    const confirmed = str(form, "confirmed") !== "0";
    await confirmBooking(ctx, str(form, "id") ?? "", confirmed);
    revalidateAgenda();
    return { ok: true, message: confirmed ? "Presença confirmada." : "Confirmação desfeita." };
  });
}

export async function rescheduleBookingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("calendar.own");
    await rescheduleBooking(ctx, str(form, "id") ?? "", {
      date: str(form, "date") ?? "",
      time: str(form, "time") ?? "",
      timezone: str(form, "timezone") ?? "America/Sao_Paulo",
    });
    revalidateAgenda();
    return { ok: true, message: "Reunião remarcada. A pessoa recebe o novo horário por e-mail." };
  });
}

// --- Tipos de reunião ---------------------------------------------------------

async function eventTypeInput(form: FormData, previousId?: string) {
  const { ctx } = await requireOrg("calendar.own");
  let previous: ReturnType<typeof readQuestions> = [];
  if (previousId) {
    const all = await listEventTypes(ctx);
    previous = readQuestions(all.find((t) => t.id === previousId)?.questions);
  }
  const stage = str(form, "stage") ?? "";
  const [pipeline_id, stage_id] = stage.includes(":") ? stage.split(":") : [null, null];
  return {
    ctx,
    input: {
      owner_user_id: str(form, "owner_user_id") || undefined,
      slug: str(form, "slug") ?? "",
      name: str(form, "name") ?? "",
      description: str(form, "description") ?? "",
      duration_minutes: str(form, "duration_minutes") ?? "",
      location_kind: str(form, "location_kind") ?? "google_meet",
      location_value: str(form, "location_value") ?? "",
      buffer_before_minutes: str(form, "buffer_before_minutes") || "0",
      buffer_after_minutes: str(form, "buffer_after_minutes") || "0",
      min_notice_minutes: String(Math.round(Number(str(form, "min_notice_hours") || "0") * 60)),
      max_days_ahead: str(form, "max_days_ahead") || "30",
      slot_step_minutes: str(form, "slot_step_minutes") || "30",
      daily_limit: str(form, "daily_limit") ?? "",
      questions: questionsFromLines(str(form, "questions") ?? "", previous),
      pipeline_id: pipeline_id || null,
      stage_id: stage_id || null,
      email_note: str(form, "email_note") ?? "",
      whatsapp_notices: form.get("whatsapp_notices") === "on",
      remind_day_before: form.get("remind_day_before") === "on",
      remind_hour_before: form.get("remind_hour_before") === "on",
      public_page: form.get("public_page") === "on",
      status: str(form, "status") === "pausado" ? "pausado" : "ativo",
    },
  };
}

export async function createEventTypeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx, input } = await eventTypeInput(form);
    await createEventType(ctx, input);
    revalidateAgenda();
    return { ok: true, message: "Tipo de reunião criado." };
  });
}

export async function updateEventTypeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const id = uuidSchema.parse(str(form, "id"));
    const { ctx, input } = await eventTypeInput(form, id);
    await updateEventType(ctx, id, input);
    revalidateAgenda();
    return { ok: true, message: "Tipo de reunião salvo." };
  });
}

export async function eventTypeStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("calendar.own");
    const status = str(form, "status") === "pausado" ? "pausado" : "ativo";
    await setEventTypeStatus(ctx, str(form, "id") ?? "", status);
    revalidateAgenda();
    return { ok: true, message: status === "pausado" ? "Pausado: a página para de aceitar reuniões." : "Ativado: a página volta a aceitar reuniões." };
  });
}

export async function deleteEventTypeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("calendar.own");
    await deleteEventType(ctx, str(form, "id") ?? "");
    revalidateAgenda();
    return { ok: true, message: "Tipo de reunião excluído." };
  });
}

// --- Horários e Google --------------------------------------------------------

export async function saveScheduleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("calendar.own");
    await saveSchedule(ctx, str(form, "user_id") || null, {
      timezone: str(form, "timezone") ?? "America/Sao_Paulo",
      days: [0, 1, 2, 3, 4, 5, 6].map((d) => str(form, `day_${d}`) ?? ""),
      overrides: str(form, "overrides") ?? "",
    });
    revalidateAgenda();
    return { ok: true, message: "Horários salvos." };
  });
}

export async function disconnectGoogleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("calendar.own");
    await disconnectGoogle(ctx, str(form, "user_id") || null);
    revalidateAgenda();
    return { ok: true, message: "Conta Google desconectada." };
  });
}
