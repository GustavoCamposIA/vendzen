"use server";

import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { isAppError, snoozeUntil, SNOOZE_OPTIONS } from "@leadify/core";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { orgPrefs } from "@/server/services/crm-common";
import {
  addNote,
  assignConversation,
  listMessages,
  reactToMessage,
  retryMessage,
  revokeMessage,
  saveDraft,
  sendMessage,
  startConversation,
  updateConversation,
  type AssignmentEventItem,
  type MessageItem,
  type NoteItem,
} from "@/server/services/conversations";
import { addOptOut, revokeOptOut } from "@/server/services/opt-outs";
import { setMyAvailability } from "@/server/services/sectors";

/** Campo de mensagem: envia ao cliente ou, no modo "Nota interna", grava a nota. */
export async function sendMessageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    if (str(form, "mode") === "note") {
      const { ctx } = await requireOrg("inbox.note");
      await addNote(ctx, str(form, "conversation_id") ?? "", { body: str(form, "body") ?? "" });
      return { ok: true };
    }
    const { ctx } = await requireOrg("inbox.reply");
    const file = form.get("file");
    await sendMessage(
      ctx,
      str(form, "conversation_id") ?? "",
      { body: str(form, "body") ?? "", reply_to_id: str(form, "reply_to_id") || null },
      file instanceof File ? file : null,
    );
    return { ok: true };
  });
}

/** Status, assumir/soltar e marcar como lida. */
export async function updateConversationAction(
  conversationId: string,
  input: { status?: "open" | "resolved"; assignee_user_id?: string | null; mark_read?: boolean },
): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("inbox.read");
    await updateConversation(ctx, conversationId, input);
    if (!input.mark_read) revalidatePath(`/atendimento/${conversationId}`);
    return { ok: true };
  });
}

export async function retryMessageAction(messageId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("inbox.reply");
    await retryMessage(ctx, messageId);
    return { ok: true, message: "Mensagem de volta na fila." };
  });
}

export async function reactToMessageAction(messageId: string, emoji: string | null): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("inbox.reply");
    await reactToMessage(ctx, messageId, { emoji });
    return { ok: true };
  });
}

export async function revokeMessageAction(messageId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("inbox.reply");
    await revokeMessage(ctx, messageId);
    return { ok: true, message: "Mensagem apagada para todos." };
  });
}

/** Página anterior do histórico (rolagem para cima). */
export async function loadOlderMessagesAction(
  conversationId: string,
  before: string,
): Promise<{
  ok: boolean;
  items?: MessageItem[];
  notes?: NoteItem[];
  events?: AssignmentEventItem[];
  before_cursor?: string | null;
  error?: string;
}> {
  try {
    const { ctx } = await requireOrg("inbox.read");
    const page = await listMessages(ctx, conversationId, { before, limit: 50 });
    return { ok: true, items: page.items, notes: page.notes, events: page.events, before_cursor: page.before_cursor };
  } catch (e) {
    unstable_rethrow(e);
    return { ok: false, error: isAppError(e) ? e.message : "Não foi possível carregar." };
  }
}

/** "Iniciar conversa" na página do contato. */
export async function startConversationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string | null = null;
  const result = await runAction(async () => {
    const { ctx } = await requireOrg("inbox.reply");
    const conv = await startConversation(ctx, {
      contact_id: str(form, "contact_id") ?? "",
      channel_session_id: str(form, "channel_session_id") || undefined,
    });
    id = conv.id;
    return { ok: true };
  });
  if (result.ok && id) redirect(`/atendimento/${id}`);
  return result;
}

/** Transferir (pessoa e/ou setor + motivo) pelo diálogo da conversa. */
export async function transferConversationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("inbox.transfer");
    const id = str(form, "conversation_id") ?? "";
    const user_id = str(form, "user_id") || null;
    const sector_id = str(form, "sector_id") || null;
    if (!user_id && !sector_id) return { ok: false, error: "Escolha uma pessoa ou um setor." };
    await assignConversation(ctx, id, { user_id, sector_id, reason: str(form, "reason") || null });
    revalidatePath(`/atendimento/${id}`);
    return { ok: true, message: "Conversa transferida." };
  });
}

/** Adiar até uma das opções (calculada no fuso da organização) ou desfazer (null). */
export async function snoozeConversationAction(conversationId: string, option: string | null): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("inbox.reply");
    let until: Date | null = null;
    if (option) {
      if (!SNOOZE_OPTIONS.some((o) => o.value === option)) return { ok: false, error: "Opção inválida." };
      until = snoozeUntil(option, new Date(), (await orgPrefs(ctx)).timezone);
    }
    await updateConversation(ctx, conversationId, { snooze_until: until });
    revalidatePath(`/atendimento/${conversationId}`);
    return { ok: true };
  });
}

/** Rascunho salvo sozinho enquanto a pessoa digita. */
export async function saveDraftAction(conversationId: string, body: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("inbox.reply");
    await saveDraft(ctx, conversationId, { body });
    return { ok: true };
  });
}

export async function setAvailabilityAction(status: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("inbox.reply");
    await setMyAvailability(ctx, { status });
    revalidatePath("/atendimento", "layout");
    return { ok: true };
  });
}

/** Opt-out manual (atendente) e reversão (gerente). */
export async function optOutAction(contactId: string, conversationId: string, revoke: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg(revoke ? "opt_outs.revoke" : "opt_outs.create");
    if (revoke) await revokeOptOut(ctx, contactId, { reason: "Revertido na conversa" });
    else await addOptOut(ctx, contactId, { reason: "Marcado pela equipe" });
    revalidatePath(`/atendimento/${conversationId}`);
    return { ok: true, message: revoke ? "O contato volta a receber mensagens." : "O contato não recebe mais mensagens." };
  });
}
