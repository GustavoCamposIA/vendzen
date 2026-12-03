"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { KnowledgeHit } from "@leadify/core";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { createSource, deleteSource, reindexSource, searchSources, setAgentKnowledge, updateSource, uploadFileSource } from "@/server/services/knowledge";

const PATH = "/ia/conhecimento";

/** Pares pergunta/resposta do editor de FAQ (linhas vazias são ignoradas). */
function faqItems(form: FormData) {
  const questions = form.getAll("question").map(String);
  const answers = form.getAll("answer").map(String);
  return questions
    .map((question, i) => ({ question: question.trim(), answer: (answers[i] ?? "").trim() }))
    .filter((it) => it.question || it.answer);
}

export async function createSourceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("ai.knowledge");
    const kind = str(form, "kind");
    const title = str(form, "title") ?? "";
    if (kind === "arquivo") {
      const file = form.get("file");
      id = (await uploadFileSource(ctx, title, file instanceof File ? file : new File([], ""))).id;
    } else {
      id = (
        await createSource(ctx, {
          kind,
          title,
          body: str(form, "body") ?? undefined,
          url: str(form, "url") ?? undefined,
          items: kind === "faq" ? faqItems(form) : undefined,
        })
      ).id;
    }
    revalidatePath(PATH);
  });
  if (state.ok && id) redirect(`${PATH}/${id}`);
  return state;
}

export async function updateSourceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.knowledge");
    const id = str(form, "id") ?? "";
    const kind = str(form, "kind");
    await updateSource(ctx, id, {
      title: str(form, "title") ?? undefined,
      body: kind === "texto" ? (str(form, "body") ?? "") : undefined,
      url: kind === "url" ? (str(form, "url") ?? "") : undefined,
      items: kind === "faq" ? faqItems(form) : undefined,
    });
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${id}`);
    return { ok: true, message: "Fonte salva. Se o conteúdo mudou, ela é indexada de novo em instantes." };
  });
}

export async function reindexSourceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.knowledge");
    const id = str(form, "id") ?? "";
    await reindexSource(ctx, id);
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${id}`);
    return { ok: true, message: "Fonte na fila para ser lida de novo." };
  });
}

export async function deleteSourceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("ai.knowledge");
    await deleteSource(ctx, str(form, "id") ?? "");
    revalidatePath(PATH);
  });
  if (state.ok) redirect(PATH);
  return state;
}

export type SearchActionResult = { ok: true; hits: KnowledgeHit[]; mode: "hibrida" | "texto"; note: string | null } | { ok: false; error: string };

/** "Testar busca": o que o agente acharia para esta pergunta. */
export async function searchKnowledgeAction(input: { query: string; sourceIds?: string[] }): Promise<SearchActionResult> {
  let result: Omit<Extract<SearchActionResult, { ok: true }>, "ok"> | null = null;
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("ai.knowledge");
    result = await searchSources(ctx, { query: input.query, source_ids: input.sourceIds?.length ? input.sourceIds : undefined });
  });
  if (!state.ok || !result) return { ok: false, error: state.error ?? "Não deu para buscar agora." };
  return { ok: true, ...(result as Omit<Extract<SearchActionResult, { ok: true }>, "ok">) };
}

/** Aba "Conhecimento" do agente: fontes do rascunho. */
export async function setAgentKnowledgeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const agentId = str(form, "agent_id") ?? "";
    const v = await setAgentKnowledge(ctx, agentId, { source_ids: form.getAll("source_ids").map(String) });
    revalidatePath(`/ia/agentes/${agentId}`);
    return { ok: true, message: `Fontes salvas no rascunho (versão ${v.version}). Teste e publique para valer nas conversas.` };
  });
}
