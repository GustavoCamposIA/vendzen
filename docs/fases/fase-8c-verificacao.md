# Fase 8c — Conectar o Google pela tela (verificação)

Plano: [fase-8c-plano.md](fase-8c-plano.md) · Decisão: [ADR 0039](../adr/0039-google-pela-tela.md).

## O que já foi conferido (automático)

- `packages/core/src/integracoes.test.ts`: endereço de volta sem barra dobrada; formato do ID do
  cliente e da chave secreta (espaços em volta saem; ID pela metade, e-mail, chave curta ou com espaço
  são recusados); só os 4 últimos da chave; a regra de salvar depois do teste (reconhecida grava
  testada, recusada não grava, Google fora do ar grava sem marcar como testada).
- `packages/channels/src/google.test.ts`: o teste da credencial manda o ID, a chave e o endereço de
  volta ao Google; `invalid_grant` = reconhecida, `invalid_client` = recusada, rede fora ou 5xx = não
  deu para testar.
- `packages/db/test/integracoes.test.ts`: nem o admin da plataforma pela sessão nem um admin de
  empresa leem ou gravam a tabela; um registro por provedor, só `google`; a auditoria registra criar,
  trocar e apagar sem nunca guardar o segredo.
- `apps/worker/test/google-credencial.test.ts`: sem linha na tela vale o ambiente; sem nenhum, não
  há Google; a da tela vale mais e a troca chega depois do cache de 60 s; segredo que não decifra cai
  no ambiente. Os testes da agenda (`booking.test.ts`) e do agente marcando reunião seguem passando.
- `apps/web/e2e/integracoes.spec.ts` (Playwright + axe): o admin da plataforma abre Admin →
  Integrações, vê os passos com links do Google Cloud e o endereço de volta; ID em formato errado é
  recusado sem gravar; credencial salva aparece como "Configurado" com só os 4 últimos da chave e
  pode ser removida; na Agenda → Google Agenda, quem não é admin da plataforma vê "Peça ao
  administrador da plataforma" e o admin da plataforma vê **Configurar o Google**, que leva ao
  assistente.
- Na mão, em 2026-12-05 (local): um ID e uma chave inventados foram mandados ao Google de verdade, o
  Google recusou, a tela mostrou "O Google recusou o ID ou a chave secreta…" e nada foi gravado.

## Roteiro do dono (na VPS, com o domínio de verdade)

Pré-requisito: a instalação atualizada (Admin → Atualizações) e uma conta Google da empresa.

1. Entre como admin da plataforma e abra **Admin → Integrações**. O Google aparece como "Não
   configurado" (ou "Configurado no servidor", se você já tinha posto no `.env`).
2. Siga os 5 passos da tela no Google Cloud (cada link abre em outra aba). No passo 5, use o botão
   **Copiar** do endereço de volta e cole em "URIs de redirecionamento autorizados".
3. Cole o ID do cliente e a chave secreta e clique em **Salvar e testar**. Esperado: "Google
   configurado. Já dá para conectar as agendas." e o selo "Configurado", com a data do teste.
4. Teste o erro: em **Trocar a credencial**, cole o mesmo ID com uma chave errada. Esperado: "O Google
   recusou…" e a credencial anterior continua valendo.
5. Entre numa empresa, abra **Agenda → Google Agenda** e clique em **Conectar o Google**. Autorize com
   a sua conta. Esperado: "Conta Google conectada."
6. Marque uma reunião de teste pela página pública de um tipo com Google Meet. Em até 1 minuto, o
   evento aparece no seu Google Agenda com o link do Meet.
7. (Opcional) **Remover** em Admin → Integrações: a Agenda volta a mostrar o aviso; cole de novo para
   ligar outra vez (com o mesmo ID, as conexões das pessoas voltam sozinhas).
