# Fase 6 — Roteiro de verificação

IA com qualquer provedor. Plano: [fase-6-plano.md](fase-6-plano.md) · decisões:
[ADR 0028](../adr/0028-provedores-de-ia-abertos.md).

## 0. Automático (feito no desenvolvimento)

- [x] `pnpm lint`, `pnpm typecheck` e unitários: core 180, ai 25, channels 15, web 3.
  - adaptador Chat Completions: tradução de ida e volta (system, ferramentas, `tool`, imagem, PDF),
    fim por limite/filtro/recusa, uso com cache, ida e volta pelo SDK com rede simulada;
  - capacidades: OpenAI com strict, esforço e `max_completion_tokens`; personalizado com o mínimo e o
    contexto do turno no fim do prompt fixo;
  - erros com o nome do provedor (`billing` em 402 e `insufficient_quota`); erro da guarda de rede não
    vira "sem conexão";
  - guarda de rede: recusa `http`, `localhost`, IP privado, metadados de nuvem (169.254.169.254), `[::1]`
    e usuário/senha no endereço;
  - modelo do agente aceita texto livre; catálogo e aviso de modelo de outro provedor.
- [x] Banco (`packages/db/test/ia.test.ts`, 3 testes novos): o admin cadastra o personalizado com as
      colunas do serviço e lê preset/endereço/protocolo/modelos; endereço e protocolo só em `custom`, só
      `https`; o admin não muda `model_ids`, endereço, protocolo nem preset; trocar o endereço volta a
      chave para "verificando". *Obs.: 2 testes antigos desse arquivo falham no banco de dev porque ele
      tem dados reais além do seed (a chave do AIsa e execuções); passam num banco recém-criado.*
- [x] Worker (`agent.test.ts` 19/19, com 2 novos; `knowledge.test.ts` + `jobs.test.ts` 14/14): servidor
      compatível com a OpenAI simulado. Conferir a chave guarda os modelos listados (sem sonda); o turno
      responde pelo endereço da empresa, com `max_tokens` e sem esforço, e grava a chamada com custo 0
      (não medido).
- [x] E2E `ia-provedores.spec.ts` (empresa Horizonte, sem tocar na chave da Sorriso): o endereço só
      aparece no personalizado; `https://localhost…` é recusado com mensagem clara; o salvo aparece como
      "Personalizado (…)" e "gasto não medido"; o novo agente pede o nome do modelo. A página passa no axe.
- [x] Migrations aplicadas no banco local sem reset (`supabase migration up`).

## A. Com uma chave real (dono)

Use uma chave de **teste**, com pouco crédito. Ela é colada só na tela.

1. [ ] Configurações → IA → Provedor **OpenAI** (ou **Google Gemini**) → colar a chave → Salvar.
       Em segundos a chave fica **Válida**.
2. [ ] Se já houver chave do AIsa/Anthropic em uso, a da OpenAI fica com "Busca na base" e "Áudio" e o
       botão **Usar na conversa**. Clique nele: a conversa passa a usar a OpenAI.
3. [ ] IA → Agentes → abrir o agente → o campo Modelo mostra a lista da OpenAI (GPT-6.2 Sol
       recomendado). Se a versão no ar usa um modelo Claude, aparece o aviso **Modelo de outro provedor**.
       Salve um rascunho com um modelo da lista e publique.
4. [ ] Aba **Testar**: "Vocês abrem sábado?" → responde. Peça "quero falar com uma pessoa" → chama a
       ferramenta e passa para a equipe.
5. [ ] No WhatsApp de teste, mande uma **foto** com texto → a IA entende (leitura com o modelo barato do
       provedor: `gpt-6-luna` ou `gemini-3.5-flash-lite`).
6. [ ] IA → Uso e orçamento: as chamadas aparecem com custo em dólar (modelo `gpt-…`/`gemini-…`).
7. [ ] (Opcional) Personalizado: Provedor **OpenRouter** (ou "Personalizado (compatível com OpenAI)" com o
       endereço https do serviço) → salvar. A chave fica Válida e o agente mostra a lista de modelos do
       provedor. Uso e orçamento mostra **não medido** e o aviso "Gasto não medido".
8. [ ] Volte a conversa para a chave de antes com **Usar esta** e remova a chave de teste.

## Não coberto aqui

- O Gemini pelo endpoint compatível com ferramentas e imagem num turno real (passo A.1–A.5 com Gemini).
- Endereço personalizado de verdade (a guarda de DNS só foi testada com nomes/IPs recusados).
