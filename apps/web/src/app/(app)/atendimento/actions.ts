"use server";

import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { isAppError } from "@leadify/core";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import {
  listMessages,
  retryMessage,
  sendMessage,
  startConversation,
  updateConversation,
  type MessageItem,
} from "@/server/services/conversations";

export async function sendMessageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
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

/** Página anterior do histórico (rolagem para cima). */
export async function loadOlderMessagesAction(
  conversationId: string,
  before: string,
): Promise<{ ok: boolean; items?: MessageItem[]; before_cursor?: string | null; error?: string }> {
  try {
    const { ctx } = await requireOrg("inbox.read");
    const page = await listMessages(ctx, conversationId, { before, limit: 50 });
    return { ok: true, items: page.items, before_cursor: page.before_cursor };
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
