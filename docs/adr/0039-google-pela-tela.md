# ADR 0039 — Credencial do Google pela tela

- Status: aceito (2026-12-05), Fase 8c. Plano: [fase-8c-plano.md](../fases/fase-8c-plano.md). Base:
  [ADR 0032](0032-agenda-propria.md) (agenda própria com Google opcional) e
  [ADR 0026](0026-codigo-aberto-instalacao-propria.md) (instalação própria).

## Contexto
O Meet e a leitura do Google Agenda dependem de um app OAuth do Google da instalação. Até aqui, o ID
e o segredo só entravam pelo `.env` da VPS (`set-env.sh`), com reinício, e a tela da agenda mandava
"ler o docs/operacao.md". Quem usa o sistema não tinha como resolver sozinho.

O app OAuth em si só se cria no console do Google Cloud, com a conta Google de quem instala: o Google
não tem API para isso. Um app central do Vendzen para todas as instalações exigiria a verificação do
Google, um endereço de volta por domínio e passaria os tokens de todos por um servidor só; fica fora.

## Decisão
- **Tabela de plataforma `platform_integrations`** (uma linha por provedor; hoje só `google`):
  `client_id` em claro, `client_secret_enc` cifrado com `integrationSecretKeys` (AES-GCM, rótulo
  HKDF `leadify:secret:*`), `secret_last4`, quem configurou e quando foi testado. Sem
  `organization_id`, como `platform_settings`: RLS ligada, nenhum grant para `authenticated`, acesso
  só por `withService`. Trigger de auditoria (o `audit_redact` tira o `*_enc`).
- **Só o platform admin configura**, uma vez para a instalação toda, em **Admin → Integrações**
  (`/admin/integracoes`): assistente com os passos do Google Cloud, o endereço de volta montado a
  partir do `APP_URL` com botão Copiar, os escopos e dois campos. Formato conferido por
  `googleIntegrationSchema` (`@vendzen/core`, `integracoes.ts`).
- **Salvar testa antes de gravar**: `GoogleCalendarClient.checkCredentials` troca um código falso no
  endpoint de token. `invalid_grant` = o Google reconheceu o cliente (credencial boa);
  `invalid_client`/`unauthorized_client` = recusada, nada é gravado. Google fora do ar = grava com o
  aviso "não deu para testar agora".
- **Leitura**: web e worker pegam a credencial por `resolveGoogleCredentials` (`@vendzen/db`) e
  caem no `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` do `.env` se não houver linha (ou se o segredo
  não decifrar). Com os dois, vale o da tela. `googleClient()` vira assíncrono. O web lê a cada uso
  (uma consulta pequena), então a troca vale na hora; o worker guarda 60 s e vê a troca em até
  1 minuto.
- **Agenda → Google Agenda**: sem credencial, o platform admin vê o botão **Configurar o Google**
  (leva ao assistente); os outros, "Peça ao administrador da plataforma para ligar o Google".
- **Remover** apaga a linha e não mexe nas conexões das pessoas: elas param de sincronizar e voltam
  quando a credencial voltar. Trocar por outro app OAuth (outro `client_id`) faz o Google recusar os
  refresh tokens antigos; a conexão vira `erro` e a pessoa conecta de novo (a tela avisa).

## Consequências
- Quem instala ainda passa uns 10 minutos no Google Cloud, mas não precisa de SSH, de terminal nem
  de reinício; as skills da VPS mandam para a tela.
- O `.env` segue valendo: nenhuma instalação que já usa o Google quebra.
- Trocar a `DATA_ENCRYPTION_KEY` perde o segredo salvo pela tela (como as chaves de IA): basta colar
  de novo.
- Migration compatível com o código anterior: só tabela nova; o código antigo continua no `.env`.
