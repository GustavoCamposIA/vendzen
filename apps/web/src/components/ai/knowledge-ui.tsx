"use client";

import { useState, useTransition } from "react";
import { PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { KNOWLEDGE_KIND_LABELS, type KnowledgeHit, type KnowledgeKind } from "@leadify/core";
import { Field, TextareaField } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { searchKnowledgeAction } from "@/app/(app)/ia/conhecimento/actions";

/** Linhas de pergunta e resposta (campos `question`/`answer` repetidos no formulário). */
export function FaqEditor({ initial = [] }: { initial?: { question: string; answer: string }[] }) {
  const [rows, setRows] = useState(() => (initial.length ? initial : [{ question: "", answer: "" }]).map((r, i) => ({ ...r, key: i })));
  const [next, setNext] = useState(rows.length);
  const add = () => {
    setRows((r) => [...r, { question: "", answer: "", key: next }]);
    setNext((n) => n + 1);
  };
  return (
    <div className="grid gap-3">
      {rows.map((row, i) => (
        <div key={row.key} className="grid gap-2 rounded-lg border p-3">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground text-xs font-medium">Pergunta {i + 1}</span>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="ml-auto"
              aria-label={`Remover pergunta ${i + 1}`}
              onClick={() => setRows((r) => r.filter((x) => x.key !== row.key))}
            >
              <Trash2Icon />
            </Button>
          </div>
          <Input name="question" defaultValue={row.question} maxLength={500} placeholder="Ex.: Vocês aceitam convênio?" aria-label={`Pergunta ${i + 1}`} />
          <Textarea name="answer" defaultValue={row.answer} maxLength={4000} rows={2} placeholder="Resposta que o agente pode usar" aria-label={`Resposta ${i + 1}`} />
        </div>
      ))}
      <div>
        <Button type="button" size="sm" variant="outline" onClick={add}>
          <PlusIcon /> Adicionar pergunta
        </Button>
      </div>
    </div>
  );
}

const KINDS: KnowledgeKind[] = ["texto", "arquivo", "url", "faq"];

/** Campos da fonte nova conforme o tipo escolhido. */
export function NewSourceFields() {
  const [kind, setKind] = useState<KnowledgeKind>("texto");
  return (
    <div className="grid gap-4">
      <input type="hidden" name="kind" value={kind} />
      <div role="radiogroup" aria-label="Tipo de fonte" className="flex flex-wrap gap-2">
        {KINDS.map((k) => (
          <Button key={k} type="button" size="sm" role="radio" aria-checked={kind === k} variant={kind === k ? "default" : "outline"} onClick={() => setKind(k)}>
            {KNOWLEDGE_KIND_LABELS[k]}
          </Button>
        ))}
      </div>
      <Field
        label="Título"
        name="title"
        maxLength={160}
        required={kind !== "arquivo"}
        placeholder={kind === "faq" ? "Ex.: Perguntas frequentes" : kind === "url" ? "Ex.: Página de preços" : "Ex.: Tabela de preços 2026"}
        hint={kind === "arquivo" ? "Em branco = nome do arquivo." : undefined}
      />
      {kind === "texto" ? (
        <TextareaField label="Texto" name="body" rows={10} maxLength={200000} required hint="Cole aqui o que o agente precisa saber: preços, horários, políticas, procedimentos." />
      ) : null}
      {kind === "url" ? (
        <Field
          label="Endereço da página"
          name="url"
          type="url"
          inputMode="url"
          required
          placeholder="https://suaempresa.com.br/precos"
          hint="Só páginas públicas (até 2 MB). O Leadify lê o texto da página agora e quando você pedir para ler de novo."
        />
      ) : null}
      {kind === "arquivo" ? (
        <Field label="Arquivo" name="file" type="file" accept=".pdf,.docx,.txt,.md,.csv" required hint="PDF, Word (.docx), .txt, .md ou .csv, até 10 MB. PDF escaneado (só imagem) não tem texto para ler." />
      ) : null}
      {kind === "faq" ? <FaqEditor /> : null}
    </div>
  );
}

/** "Testar busca": mostra os trechos que o agente receberia para a pergunta. */
export function KnowledgeSearchBox({ sourceIds }: { sourceIds?: string[] }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ hits: KnowledgeHit[]; mode: string; note: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function run(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setError(null);
    start(async () => {
      const r = await searchKnowledgeAction({ query: q, sourceIds });
      if (r.ok) setResult(r);
      else setError(r.error);
    });
  }

  return (
    <div className="grid gap-3">
      <form onSubmit={run} className="flex gap-2" role="search">
        <Input value={query} onChange={(e) => setQuery(e.target.value)} maxLength={500} placeholder="Pergunte como um cliente: aceita convênio?" aria-label="Pergunta para testar a busca" />
        <Button type="submit" disabled={pending || !query.trim()}>
          <SearchIcon /> {pending ? "Buscando…" : "Buscar"}
        </Button>
      </form>
      {error ? <p className="text-destructive text-sm">{error}</p> : null}
      {result ? (
        <div className="grid gap-2" aria-live="polite">
          <p className="text-muted-foreground text-xs">
            {result.mode === "hibrida" ? "Busca por significado e por palavras." : "Busca só por palavras (sem chave da OpenAI)."}
            {result.note ? ` ${result.note}` : ""}
          </p>
          {result.hits.length === 0 ? <p className="text-sm">Nada encontrado. O agente diria que vai verificar e passaria para a equipe.</p> : null}
          {result.hits.map((h, i) => (
            <div key={h.chunkId} className="grid gap-1 rounded-lg border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">#{i + 1}</Badge>
                <span className="font-medium">{h.sourceTitle}</span>
                <span className="text-muted-foreground ml-auto text-xs">relevância {h.score.toFixed(4)}</span>
              </div>
              <p className="whitespace-pre-wrap">{h.content.length > 600 ? `${h.content.slice(0, 600)}…` : h.content}</p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
