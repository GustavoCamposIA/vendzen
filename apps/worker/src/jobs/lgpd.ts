import { strToU8, zipSync, type Zippable } from "fflate";
import { decryptPii } from "@vendzen/core/pii";
import { sql, withOrg, withService, type Job, type Tx } from "@vendzen/db";
import { attachmentsBucket, extensionFor, lgpdExportsBucket, mediaBucket, piiKeys } from "../integrations";
import { logger } from "../logger";
import { payloadOf, PermanentError } from "./shared";

/**
 * Solicitações do titular (Fase 5c, ADR 0024). A tela registra, um gerente aprova e a RPC
 * `decide_lgpd_request` enfileira um destes jobs (dedupe `lgpd:<id>`).
 *
 * - `lgpd.erase`: apaga os arquivos do Storage ANTES (lidos por `app.contact_storage_paths`;
 *   arquivo que já não existe não é erro), depois roda `app.erase_contact` e grava o recibo na
 *   mesma transação. Repetir é seguro: o segundo passe não acha mais nada.
 * - `lgpd.export`: ZIP com `dados.json` legível + a mídia que ainda existir, no bucket privado
 *   `lgpd-exports`, baixado por link assinado; some em 7 dias (`lgpd.cleanup`).
 */

const EXPORT_TTL_DAYS = 7;
/** Teto da mídia no ZIP; o que passar fica listado em `dados.json` como "não incluída". */
const EXPORT_MEDIA_MAX_BYTES = 200 * 1024 * 1024;
const REMOVE_BATCH = 100;

type RequestRow = {
  id: string;
  contact_id: string;
  kind: "exportar" | "apagar" | "corrigir";
  status: string;
  export_path: string | null;
};

/** Carrega a solicitação e a marca `executando`; devolve null se não há nada a fazer. */
async function start(orgId: string, requestId: string, kind: RequestRow["kind"]): Promise<RequestRow | null> {
  return withOrg({ orgId }, async (trx, org) => {
    const req = await trx
      .selectFrom("lgpd_requests")
      .select(["id", "contact_id", "kind", "status", "export_path"])
      .where("organization_id", "=", org)
      .where("id", "=", requestId)
      .forUpdate()
      .executeTakeFirst();
    if (!req) throw new PermanentError("Solicitação LGPD não encontrada");
    if (req.kind !== kind) throw new PermanentError(`Solicitação de ${req.kind} num job de ${kind}`);
    if (!["aprovada", "executando", "erro"].includes(req.status)) return null; // concluída/recusada
    await trx
      .updateTable("lgpd_requests")
      .set({ status: "executando", error: null })
      .where("organization_id", "=", org)
      .where("id", "=", req.id)
      .execute();
    return req;
  });
}

async function fail(orgId: string, requestId: string, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  await withOrg({ orgId }, (trx, org) =>
    trx
      .updateTable("lgpd_requests")
      .set({ status: "erro", error: message.slice(0, 1000) })
      .where("organization_id", "=", org)
      .where("id", "=", requestId)
      .where("status", "=", "executando")
      .execute(),
  ).catch(() => undefined);
}

function orgOf(job: Job): string {
  if (!job.organization_id) throw new PermanentError("Job LGPD sem organização");
  return job.organization_id;
}

function requestIdOf(job: Job): string {
  const { request_id } = payloadOf<{ request_id?: string }>(job);
  if (!request_id) throw new PermanentError("Job LGPD sem request_id");
  return request_id;
}

async function removeAll(bucket: Awaited<ReturnType<typeof mediaBucket>>, paths: string[]) {
  for (let i = 0; i < paths.length; i += REMOVE_BATCH) {
    const { error } = await bucket.remove(paths.slice(i, i + REMOVE_BATCH));
    if (error) throw new Error(`Falha ao apagar arquivos: ${error.message}`);
  }
}

// ----------------------------------------------------------------------------
// Apagar
// ----------------------------------------------------------------------------

export async function eraseContactJob(job: Job): Promise<void> {
  const orgId = orgOf(job);
  const requestId = requestIdOf(job);
  const req = await start(orgId, requestId, "apagar");
  if (!req) return;
  try {
    // 1) Arquivos: mídia das conversas, anexos dos leads e exportações anteriores do titular.
    const { paths, exports } = await withOrg({ orgId }, async (trx, org) => {
      const rows = await sql<{ bucket: string; path: string }>`
        select bucket, path from app.contact_storage_paths(${org}::uuid, ${req.contact_id}::uuid)`.execute(trx);
      const old = await trx
        .selectFrom("lgpd_requests")
        .select(["id", "export_path"])
        .where("organization_id", "=", org)
        .where("contact_id", "=", req.contact_id)
        .where("export_path", "is not", null)
        .execute();
      return { paths: rows.rows, exports: old };
    });
    const media = paths.filter((p) => p.bucket === "media").map((p) => p.path);
    const attachments = paths.filter((p) => p.bucket === "attachments").map((p) => p.path);
    if (media.length) await removeAll(await mediaBucket(), media);
    if (attachments.length) await removeAll(await attachmentsBucket(), attachments);
    if (exports.length) await removeAll(await lgpdExportsBucket(), exports.map((e) => e.export_path!));

    // 2) Banco: cascata + recibo, na mesma transação.
    await withOrg({ orgId }, async (trx, org) => {
      const { rows } = await sql<{ receipt: Record<string, number> }>`
        select app.erase_contact(${org}::uuid, ${req.contact_id}::uuid) as receipt`.execute(trx);
      const receipt = {
        ...rows[0]!.receipt,
        arquivos_de_midia: media.length,
        arquivos_de_anexo: attachments.length,
        exportacoes_anteriores: exports.length,
      };
      if (exports.length) {
        await trx
          .updateTable("lgpd_requests")
          .set({ export_path: null, export_expires_at: null })
          .where("organization_id", "=", org)
          .where(
            "id",
            "in",
            exports.map((e) => e.id),
          )
          .execute();
      }
      await trx
        .updateTable("lgpd_requests")
        .set({ status: "concluida", completed_at: new Date(), result: JSON.stringify(receipt), error: null })
        .where("organization_id", "=", org)
        .where("id", "=", req.id)
        .execute();
    });
    logger.info({ org: orgId, request: req.id }, "dados do titular apagados (LGPD)");
  } catch (err) {
    await fail(orgId, req.id, err);
    throw err;
  }
}

// ----------------------------------------------------------------------------
// Exportar
// ----------------------------------------------------------------------------

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

async function contactIds(trx: Tx, org: string, contactId: string): Promise<string[]> {
  const rows = await trx
    .selectFrom("contacts")
    .select("id")
    .where("organization_id", "=", org)
    .where((eb) => eb.or([eb("id", "=", contactId), eb("merged_into", "=", contactId)]))
    .execute();
  return rows.map((r) => r.id);
}

type MediaRef = { message_id: string; path: string; file: string; size: number | null };

/** Junta tudo o que a empresa guarda do titular, em português e sem ids internos de outras pessoas. */
async function collect(trx: Tx, org: string, contactId: string) {
  const ids = await contactIds(trx, org, contactId);
  const [organization, contacts, phones, identities, leads, tasks, captures, requests, bookings] = await Promise.all([
    trx.selectFrom("organizations").select(["name"]).where("id", "=", org).executeTakeFirstOrThrow(),
    trx
      .selectFrom("contacts")
      .select([
        "id",
        "name",
        "phone_e164",
        "email",
        "cpf_enc",
        "birth_date",
        "address",
        "tags",
        "custom_fields",
        "source",
        "consent",
        "blocked_at",
        "blocked_reason",
        "created_at",
        "merged_into",
      ])
      .where("organization_id", "=", org)
      .where("id", "in", ids)
      .execute(),
    trx
      .selectFrom("contact_phones")
      .select(["phone_e164", "label"])
      .where("organization_id", "=", org)
      .where("contact_id", "in", ids)
      .execute(),
    trx
      .selectFrom("contact_identities")
      .select(["provider", "display_name", "created_at"])
      .where("organization_id", "=", org)
      .where("contact_id", "in", ids)
      .execute(),
    trx
      .selectFrom("leads as l")
      .innerJoin("pipelines as p", "p.id", "l.pipeline_id")
      .innerJoin("stages as s", "s.id", "l.stage_id")
      .select([
        "l.id",
        "l.title",
        "l.status",
        "l.value_cents",
        "l.currency",
        "l.source",
        "l.created_at",
        "l.won_at",
        "l.lost_at",
        "p.name as pipeline",
        "s.name as stage",
      ])
      .where("l.organization_id", "=", org)
      .where("l.contact_id", "in", ids)
      .execute(),
    trx
      .selectFrom("tasks")
      .select(["title", "description", "status", "due_at", "completed_at", "lead_id", "contact_id"])
      .where("organization_id", "=", org)
      .where((eb) =>
        eb.or([
          eb("contact_id", "in", ids),
          eb("lead_id", "in", eb.selectFrom("leads").select("id").where("organization_id", "=", org).where("contact_id", "in", ids)),
        ]),
      )
      .execute(),
    trx
      .selectFrom("webhook_lead_captures as w")
      .innerJoin("webhook_sources as s", "s.id", "w.source_id")
      .select(["s.name as source", "w.fields", "w.received_at"])
      .where("w.organization_id", "=", org)
      .where("w.contact_id", "in", ids)
      .execute(),
    trx
      .selectFrom("lgpd_requests")
      .select(["kind", "channel", "status", "created_at", "completed_at"])
      .where("organization_id", "=", org)
      .where("contact_id", "in", ids)
      .execute(),
    trx
      .selectFrom("bookings")
      .select(["title", "starts_at", "ends_at", "status", "invitee_name", "invitee_email", "invitee_phone", "answers", "cancel_reason", "created_at"])
      .where("organization_id", "=", org)
      .where("contact_id", "in", ids)
      .orderBy("starts_at")
      .execute(),
  ]);

  const leadIds = leads.map((l) => l.id);
  const leadNotes = leadIds.length
    ? await trx
        .selectFrom("lead_notes")
        .select(["lead_id", "body", "created_at"])
        .where("organization_id", "=", org)
        .where("lead_id", "in", leadIds)
        .orderBy("created_at")
        .execute()
    : [];

  const conversations = await trx
    .selectFrom("conversations as c")
    .innerJoin("channel_sessions as cs", "cs.id", "c.channel_session_id")
    .select(["c.id", "c.status", "c.created_at", "cs.name as channel"])
    .where("c.organization_id", "=", org)
    .where("c.contact_id", "in", ids)
    .orderBy("c.created_at")
    .execute();
  const convIds = conversations.map((c) => c.id);
  const [messages, convNotes] = convIds.length
    ? await Promise.all([
        trx
          .selectFrom("messages")
          .select([
            "id",
            "conversation_id",
            "direction",
            "type",
            "body",
            "derived_text",
            "media_path",
            "media_filename",
            "media_mime",
            "media_size",
            "media_status",
            "status",
            "sent_via",
            "sent_at",
          ])
          .where("organization_id", "=", org)
          .where("conversation_id", "in", convIds)
          .orderBy("sent_at")
          .orderBy("id")
          .execute(),
        trx
          .selectFrom("conversation_notes")
          .select(["conversation_id", "body", "created_at"])
          .where("organization_id", "=", org)
          .where("conversation_id", "in", convIds)
          .orderBy("created_at")
          .execute(),
      ])
    : [[], []];

  const mediaRefs: MediaRef[] = [];
  const json = {
    gerado_em: new Date().toISOString(),
    empresa: organization.name,
    observacao:
      "Cópia dos dados pessoais guardados por esta empresa no Vendzen (LGPD, art. 18, II). Datas em UTC; valores em centavos.",
    contato: contacts.map((c) => ({
      nome: c.name,
      telefone: c.phone_e164,
      email: c.email,
      cpf: c.cpf_enc ? safeDecrypt(c.cpf_enc) : null,
      nascimento: c.birth_date,
      endereco: c.address,
      etiquetas: c.tags,
      campos_personalizados: c.custom_fields,
      origem: c.source,
      consentimento: c.consent,
      bloqueado_em: iso(c.blocked_at),
      motivo_do_bloqueio: c.blocked_reason,
      cadastrado_em: iso(c.created_at),
      mesclado_em_outro: c.merged_into ? true : undefined,
    })),
    telefones_adicionais: phones.map((p) => ({ telefone: p.phone_e164, rotulo: p.label })),
    identidades_no_whatsapp: identities.map((i) => ({ canal: i.provider, nome_exibido: i.display_name, desde: iso(i.created_at) })),
    oportunidades: leads.map((l) => ({
      titulo: l.title,
      funil: l.pipeline,
      etapa: l.stage,
      situacao: l.status,
      valor_centavos: l.value_cents === null ? null : Number(l.value_cents),
      moeda: l.currency,
      origem: l.source,
      criada_em: iso(l.created_at),
      ganha_em: iso(l.won_at),
      perdida_em: iso(l.lost_at),
      notas: leadNotes.filter((n) => n.lead_id === l.id).map((n) => ({ texto: n.body, em: iso(n.created_at) })),
    })),
    tarefas: tasks.map((t) => ({
      titulo: t.title,
      descricao: t.description,
      situacao: t.status,
      prazo: iso(t.due_at),
      concluida_em: iso(t.completed_at),
    })),
    conversas: conversations.map((c) => ({
      canal: c.channel,
      situacao: c.status,
      iniciada_em: iso(c.created_at),
      notas_internas: convNotes.filter((n) => n.conversation_id === c.id).map((n) => ({ texto: n.body, em: iso(n.created_at) })),
      mensagens: messages
        .filter((m) => m.conversation_id === c.id)
        .map((m) => {
          let arquivo: string | null = null;
          if (m.media_path) {
            arquivo = `midia/${m.id}.${extensionFor(m.media_mime, m.media_filename)}`;
            mediaRefs.push({ message_id: m.id, path: m.media_path, file: arquivo, size: m.media_size === null ? null : Number(m.media_size) });
          }
          return {
            em: iso(m.sent_at),
            sentido: m.direction === "in" ? "recebida da pessoa" : "enviada pela empresa",
            enviada_por: m.direction === "out" ? m.sent_via : undefined,
            tipo: m.type,
            texto: m.body,
            texto_extraido_da_midia: m.derived_text ?? undefined,
            nome_do_arquivo: m.media_filename ?? undefined,
            arquivo: arquivo ?? undefined,
            midia: m.media_status === "none" ? undefined : m.media_status,
            situacao: m.status,
          };
        }),
    })),
    reunioes: bookings.map((b) => ({
      titulo: b.title,
      inicio: iso(b.starts_at),
      fim: iso(b.ends_at),
      situacao: b.status,
      nome_informado: b.invitee_name,
      email_informado: b.invitee_email,
      whatsapp_informado: b.invitee_phone,
      respostas: b.answers,
      motivo_do_cancelamento: b.cancel_reason ?? undefined,
      marcada_em: iso(b.created_at),
    })),
    formularios_recebidos: captures.map((c) => ({ fonte: c.source, campos: c.fields, recebido_em: iso(c.received_at) })),
    solicitacoes_lgpd: requests.map((r) => ({
      tipo: r.kind,
      canal: r.channel,
      situacao: r.status,
      aberta_em: iso(r.created_at),
      concluida_em: iso(r.completed_at),
    })),
  };
  return { json, mediaRefs, counts: { mensagens: messages.length, conversas: conversations.length, oportunidades: leads.length } };
}

function safeDecrypt(value: string): string | null {
  try {
    return decryptPii(piiKeys(), value);
  } catch {
    return null; // chave trocada sem recifrar (ADR 0010): sai sem CPF em vez de falhar a exportação
  }
}

const README = `Seus dados pessoais

Este arquivo foi gerado a seu pedido, conforme a Lei Geral de Proteção de Dados (Lei 13.709/2018, art. 18).

- dados.json: tudo o que a empresa guarda sobre você no sistema (cadastro, consentimento, oportunidades,
  tarefas, conversas e mensagens, formulários recebidos e suas solicitações).
- midia/: fotos, áudios e documentos das conversas que ainda estavam guardados.

Dúvidas ou correções: responda pelo mesmo canal em que fez o pedido.
`;

export async function exportContactJob(job: Job): Promise<void> {
  const orgId = orgOf(job);
  const requestId = requestIdOf(job);
  const req = await start(orgId, requestId, "exportar");
  if (!req) return;
  try {
    const { json, mediaRefs, counts } = await withOrg({ orgId }, (trx, org) => collect(trx, org, req.contact_id));

    const files: Zippable = {};
    let mediaBytes = 0;
    const skipped: string[] = [];
    if (mediaRefs.length) {
      const bucket = await mediaBucket();
      for (const ref of mediaRefs) {
        if (mediaBytes + (ref.size ?? 0) > EXPORT_MEDIA_MAX_BYTES) {
          skipped.push(ref.file);
          continue;
        }
        const { data, error } = await bucket.download(ref.path);
        if (error || !data) {
          skipped.push(ref.file);
          continue;
        }
        const bytes = new Uint8Array(await data.arrayBuffer());
        mediaBytes += bytes.byteLength;
        files[ref.file] = [bytes, { level: 0 }]; // mídia já vem comprimida
      }
    }
    const body = { ...json, arquivos_nao_incluidos: skipped.length ? skipped : undefined };
    files["dados.json"] = strToU8(JSON.stringify(body, null, 2));
    files["LEIA-ME.txt"] = strToU8(README);
    const zip = zipSync(files, { level: 6 });

    const path = `${orgId}/${req.id}.zip`;
    const bucket = await lgpdExportsBucket();
    const { error } = await bucket.upload(path, zip, { contentType: "application/zip", upsert: true });
    if (error) throw new Error(`Falha ao gravar a exportação: ${error.message}`);

    await withOrg({ orgId }, (trx, org) =>
      trx
        .updateTable("lgpd_requests")
        .set({
          status: "concluida",
          completed_at: new Date(),
          export_path: path,
          export_expires_at: new Date(Date.now() + EXPORT_TTL_DAYS * 86_400_000),
          result: JSON.stringify({
            ...counts,
            arquivos_de_midia: mediaRefs.length - skipped.length,
            arquivos_nao_incluidos: skipped.length,
            bytes: zip.byteLength,
          }),
          error: null,
        })
        .where("organization_id", "=", org)
        .where("id", "=", req.id)
        .execute(),
    );
    logger.info({ org: orgId, request: req.id, bytes: zip.byteLength }, "exportação LGPD pronta");
  } catch (err) {
    await fail(orgId, req.id, err);
    throw err;
  }
}

// ----------------------------------------------------------------------------
// Limpeza diária das exportações vencidas
// ----------------------------------------------------------------------------

export async function cleanupLgpdExports(_job: Job): Promise<void> {
  const expired = await withService("worker:lgpd-cleanup", (trx) =>
    trx
      .selectFrom("lgpd_requests")
      .select(["id", "organization_id", "export_path"])
      .where("export_path", "is not", null)
      .where("export_expires_at", "<", new Date())
      .limit(500)
      .execute(),
  );
  if (!expired.length) return;
  await removeAll(await lgpdExportsBucket(), expired.map((r) => r.export_path!));
  const byOrg = new Map<string, string[]>();
  for (const r of expired) byOrg.set(r.organization_id, [...(byOrg.get(r.organization_id) ?? []), r.id]);
  for (const [orgId, ids] of byOrg) {
    await withOrg({ orgId }, (trx, org) =>
      trx
        .updateTable("lgpd_requests")
        .set({ export_path: null, export_expires_at: null })
        .where("organization_id", "=", org)
        .where("id", "in", ids)
        .execute(),
    );
  }
  logger.info({ removed: expired.length }, "exportações LGPD vencidas apagadas");
}
