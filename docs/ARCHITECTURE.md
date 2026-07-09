# GLPI WhatsApp Bot — Typebot Edition (Arquitetura)

> Documentação técnica detalhada. Para visão geral e instalação, veja o
> [README](../README.md) na raiz do projeto.

Evolução do protótipo [`chatbot_glpi`](https://github.com/lucasldantas/chatbot_glpi): mesma integração
GLPI + Chatwoot, mas com a camada de conversa migrada para o **Typebot**
(self-hosted) e o gateway de WhatsApp **desacoplado e intercambiável** entre a
**Evolution API** (testes/homologação) e a **API oficial da Meta** (produção).

> Autenticação via JumpCloud (CPF em duas etapas) foi removida do escopo desta
> versão — o protótipo original continua sendo a referência para reintroduzi-la
> depois, se necessário.

---

## Índice

1. [Por que migrar](#1-por-que-migrar)
2. [O que foi reaproveitado do protótipo](#2-o-que-foi-reaproveitado-do-protótipo)
3. [Arquitetura](#3-arquitetura)
4. [Contrato de API — Typebot ↔ backend ↔ GLPI/Chatwoot](#4-contrato-de-api)
5. [Interface WhatsAppProvider](#5-interface-whatsappprovider)
6. [Estrutura do projeto](#6-estrutura-do-projeto)
7. [Subindo o ambiente](#7-subindo-o-ambiente)
8. [Como o fluxo do Typebot funciona](#8-como-o-fluxo-do-typebot-funciona)
9. [Configurando cada provedor WhatsApp](#9-configurando-cada-provedor-whatsapp)
10. [Chatwoot: inbox para cada canal](#10-chatwoot-inbox-para-cada-canal)
11. [Checklist de migração testes → produção](#11-checklist-de-migração-testes--produção)
12. [O que falta configurar manualmente](#12-o-que-falta-configurar-manualmente)

---

## 1. Por que migrar

No protótipo, cada pergunta, mensagem ou ordem de etapas está hardcoded em
`bot/src/flows/*.flow.ts` — mudar uma frase exige rebuild + deploy do
container. Nesta versão, o Typebot assume o papel de motor de conversa: os
fluxos (identificação, menu, abertura de chamado, consulta, onboarding,
handoff, CSAT) são editados visualmente no builder, sem tocar em código.

## 2. O que foi reaproveitado do protótipo

| Arquivo do protótipo | Situação nesta versão |
|---|---|
| `services/glpi.service.ts` | **Reaproveitado ~100%** — copiado para `backend/src/services/glpi.service.ts` sem mudança de lógica. Só muda quem chama (antes os `.flow.ts`, agora as rotas REST). Busca/geração de artigos de KB (que dependia do Claude) foi removida junto com essa simplificação. |
| `services/chatwoot.service.ts` | **Reaproveitado ~95%** — mesmas funções; passou a ser chamado pelas rotas `/api/handoff` e `/api/csat` e pelo webhook do Chatwoot. |
| `services/chatwoot-db.service.ts` | **Reaproveitado 100%** — INSERT direto na tabela `csat_survey_responses`. |
| `services/jumpcloud.service.ts` | **Não portado** — JumpCloud ficou fora do escopo desta versão (decisão explícita). Pode ser reintroduzido depois como um passo extra em `/api/auth/identify`. |
| `services/claude.service.ts` | **Não portado** — a busca na base de conhecimento e a geração automática de artigos (ambas dependentes do Claude) foram removidas do escopo desta versão para simplificar o bot; o fluxo vai direto de "descrever o problema" para abertura de chamado. |
| `session/redis.ts` | **Reescrito** — antes guardava o *estado do fluxo* (`WAITING_EMAIL`, `MENU`, ...); agora guarda só o necessário para a ponte rotear mensagens (`typebotSessionId`, modo `BOT`/`HANDOFF`, IDs do Chatwoot/GLPI). O estado da conversa em si passou a viver dentro do próprio Typebot. |
| `flows/*.flow.ts` | **Substituídos pelos fluxos visuais do Typebot** — a lógica de texto/ordem de perguntas vira blocos no builder (seção 8). O que cada flow fazia *com* GLPI/Chatwoot virou as rotas em `routes/api.routes.ts`. |
| `webhooks/evolution.webhook.ts` | **Substituído** por `routes/webhooks.routes.ts` + `bridge/typebot-bridge.ts`, que roteiam para o Typebot (modo BOT) ou fazem proxy direto pro Chatwoot (modo HANDOFF) — igual em espírito, agnóstico de provedor agora. |
| `webhooks/chatwoot.webhook.ts` | **Adaptado** — mesma lógica de encaminhar mensagem do agente; ao resolver a conversa, aciona a pergunta de CSAT direto pela ponte (`bridge/typebot-bridge.ts`, fora do Typebot) em vez de setar um estado Redis fixo, e agora também copia a transcrição + anexos da conversa pro chamado do GLPI vinculado (`attachTranscriptToTicket`). A geração automática de artigo de KB (que rodava aqui) foi removida. |
| `services/evolution.service.ts` | **Extraído para trás da interface `WhatsAppProvider`** (`providers/evolution.provider.ts`) — mesmas chamadas HTTP, reorganizadas. |

## 3. Arquitetura

```
                         WhatsApp (usuário)
                                │
                 ┌──────────────┴───────────────┐
                 │ (só um ativo por ambiente,    │
                 │  trocado via WHATSAPP_PROVIDER)│
                 ▼                               ▼
         Evolution API                   Meta Cloud API
      (testes/homologação)              (produção, WhatsApp
      apikey · webhook JSON              Business Platform oficial)
      próprio · sem limite de           Bearer token · webhook
      janela de 24h · mídia             assinado (App Secret) ·
      base64                            janela de 24h + templates ·
                 │                       mídia via media_id
                 └───────────────┬───────────────┘
                                 ▼
                 ┌───────────────────────────────────────┐
                 │     Backend de integração (Node/TS)     │
                 │                                         │
                 │  providers/  (WhatsAppProvider)          │
                 │   ├─ evolution.provider.ts               │
                 │   └─ meta.provider.ts                    │
                 │                                         │
                 │  routes/webhooks.routes.ts               │
                 │   POST/GET /webhook/whatsapp  (único,     │
                 │   independe do provedor ativo)            │
                 │   POST /webhook/chatwoot                  │
                 │                                         │
                 │  bridge/typebot-bridge.ts                 │
                 │   - modo BOT   -> Typebot Chat API        │
                 │   - modo HANDOFF -> proxy direto Chatwoot │
                 │                                         │
                 │  routes/api.routes.ts  (chamado PELO      │
                 │  Typebot via bloco "HTTP Request")        │
                 │   /api/auth/identify                      │
                 │   /api/tickets  /api/tickets/:id          │
                 │   /api/tickets/select  /api/handoff       │
                 │   /api/csat                                │
                 │                                         │
                 │  services/ (glpi, chatwoot,                │
                 │  chatwoot-db) — reaproveitados do          │
                 │  protótipo quase sem alteração             │
                 └───────┬───────────┬───────────┬─────────┘
                         │           │           │
                         ▼           ▼           ▼
                Typebot Viewer   GLPI (ext)   Chatwoot
                (Chat API)      chamados/     atendimento
                 fluxos          usuários     humano/CSAT
                 visuais
```

**Por que o backend também é "ponte" e não só API:** o Typebot open-source
não tem canal nativo de WhatsApp (isso é recurso pago do Typebot Cloud). Por
isso o backend cumpre dois papéis:

1. **Ponte** — recebe o webhook do gateway WhatsApp ativo, normaliza a
   mensagem, chama a *Chat API* do Typebot Viewer (`startChat`/`continueChat`)
   e traduz a resposta de volta para mensagens WhatsApp. Se `continueChat`
   falhar com 404 "Session not found" (a sessão do usuário ficou órfã porque
   o fluxo foi republicado — builder ou `load-typebot-flow.sh` — enquanto a
   conversa estava em andamento), a ponte detecta e inicia uma sessão nova
   automaticamente, transparente pro usuário, em vez de mostrar erro.
2. **API de negócio** — expõe os endpoints que os blocos "HTTP Request" dentro
   do próprio fluxo do Typebot chamam para falar com GLPI/Chatwoot.

Durante o handoff humano, a ponte **para de repassar mensagens ao Typebot** e
faz proxy direto WhatsApp ↔ Chatwoot (mesmo comportamento do estado
`HUMAN_HANDOFF` no protótipo). Quando o Chatwoot resolve a conversa, a ponte
faz duas coisas, nenhuma delas passando pelo Typebot:

1. Envia a pergunta de CSAT diretamente (a API pública do Typebot não permite
   retomar uma sessão a partir de um grupo específico; só o bloco interno
   "Jump" faz isso, e ele não existe fora de uma sessão já em andamento).
   Pode ser desligado com `CSAT_ENABLED=false` no `.env` (detalhes no bloco
   "CSAT" da seção 8).
2. Copia a transcrição do atendimento (mensagens de usuário/analista) e os
   anexos trocados na conversa para dentro do chamado do GLPI vinculado,
   como um followup **privado** (só a equipe de TI vê, não aparece pro
   solicitante no portal). Se a conversa não tiver chamado vinculado, esse
   passo é pulado silenciosamente. Ver `attachTranscriptToTicket` em
   `webhooks/chatwoot.webhook.ts`.

**Expiração da sessão:** a sessão da ponte (`wa:session:<phone>` no Redis)
expira depois de `SESSION_TTL_SECONDS` (padrão `3600` = 1h) **sem nenhuma
mensagem do usuário** — é uma janela deslizante, resetada a cada mensagem
dele (`session/redis.ts`, `saveSession` usa `SETEX`). Quando expira, tudo se
perde (modo, identificação, vínculo com a conversa do Chatwoot) e a próxima
mensagem começa do zero. Atenção: só mensagens **do usuário** resetam o
relógio — se ele estiver em `HANDOFF` esperando resposta de um analista e o
analista demorar mais que o TTL, a sessão expira mesmo com a conversa ainda
aberta no Chatwoot; a próxima mensagem do usuário nesse caso é tratada como
conversa nova.

## 4. Contrato de API

Endpoints do backend chamados pelos blocos **HTTP Request** do Typebot:

| Método/rota | Body/Query | Resposta | Uso no fluxo |
|---|---|---|---|
| `POST /api/auth/identify` | `{ email }` | `{ found, glpiUserId, firstName, fullName, email }` | Identificação |
| `POST /api/tickets` | `{ title, description, glpiUserId?, requesterName?, requesterEmail?, categoryId? }` | `{ ticketId, ticketUrl }` | Abertura de chamado / onboarding |
| `GET /api/tickets?glpiUserId=&phone=` | — | `{ count, summary, tickets[] }` | Consultar meus chamados (lista) |
| `POST /api/tickets/select` | `{ phone, choice }` | `{ found, detail }` | Consultar meus chamados (detalhe) |
| `POST /api/handoff` | `{ phone, name, email, isAnonymous?, ticketId?, ticketUrl?, subject?, description? }` | `{ conversationId }` | Transferência para analista |

> `POST /api/csat` também existe em `api.routes.ts`, mas **não é chamado pelo
> fluxo do Typebot** — a pergunta e a nota de CSAT são tratadas inteiramente
> dentro da ponte (`bridge/typebot-bridge.ts`, funções `resumeAtCsat`/
> `handleCsatReply`), controladas por `CSAT_ENABLED` no `.env`.

Webhooks recebidos **pelo** backend (não fazem parte do fluxo do Typebot):

| Rota | Origem | Função |
|---|---|---|
| `GET/POST /webhook/whatsapp` | Evolution API ou Meta Cloud API (o que estiver ativo) | Entrada de mensagens do usuário → aciona a ponte |
| `POST /webhook/chatwoot` | Chatwoot | Mensagem do agente → WhatsApp; conversa resolvida → CSAT + transcrição/anexos no chamado do GLPI |

Todas as rotas e tipos completos estão em [`backend/src/routes/api.routes.ts`](backend/src/routes/api.routes.ts)
e [`backend/src/routes/webhooks.routes.ts`](backend/src/routes/webhooks.routes.ts).

## 5. Interface WhatsAppProvider

Definida em [`backend/src/providers/types.ts`](backend/src/providers/types.ts):

```ts
interface WhatsAppProvider {
  readonly name: 'evolution' | 'meta';
  sendText(to, text): Promise<void>;
  sendMedia(to, media): Promise<void>;          // imagem/vídeo/documento/áudio
  sendChoice(to, title, options): Promise<void>; // menus (lista/interativo)
  sendTemplate(to, templateName, lang, params?): Promise<void>;
  markAsRead(message): Promise<void>;
  downloadMedia(media): Promise<{ base64, mimetype } | null>;
  verifyWebhookHandshake(query): string | null;   // handshake GET (só Meta)
  validateWebhookSignature(rawBody, headers): boolean; // assinatura (só Meta)
  parseWebhookPayload(body): NormalizedInboundMessage[];
}
```

`providers/index.ts` escolhe a implementação em runtime a partir de
`WHATSAPP_PROVIDER` — nenhum outro arquivo do backend (bridge, rotas, webhooks)
sabe ou precisa saber qual provedor está ativo.

| Diferença | Evolution API | Meta Cloud API |
|---|---|---|
| Autenticação de saída | header `apikey` | `Authorization: Bearer <access_token>` |
| Payload de webhook | evento `messages.upsert` (Baileys) | `entry[].changes[].value.messages[]` |
| Verificação de webhook | não existe | handshake `GET` com `hub.challenge` |
| Assinatura do webhook | não existe (segurança = apikey) | `X-Hub-Signature-256` (HMAC-SHA256 com App Secret) |
| Envio de mídia | base64 direto no payload | precisa `POST /media` antes (upload) e referenciar por `media id` |
| Recebimento de mídia | base64 via `getBase64FromMediaMessage` | `media id` → `GET /{id}` (pega URL assinada) → `GET` autenticado na URL |
| Mensagem fora da janela de 24h | livre, sem restrição | **exige template pré-aprovado** (`sendTemplate`) |
| Limite de taxa | definido pela própria instância/infra | por *tier* de qualidade/volume do número, controlado pela Meta |

## 6. Estrutura do projeto

```
chatbot_glpi_typebot/            (esta pasta)
├── docker-compose.yml
├── .env.example                 # variáveis comuns
├── .env.testing.example         # + Evolution API
├── .env.production.example      # + Meta Cloud API
├── scripts/
│   ├── install.sh                # instalador interativo (recomendado)
│   ├── init-db.sql.template
│   ├── generate-init-db.sh       # gera scripts/init-db.sql a partir do .env
│   ├── fetch-evolution-source.sh # baixa o fonte da Evolution (só p/ testes)
│   ├── load-typebot-flow.sh      # carrega typebot/flow-template.json no workspace logado
│   └── generate_typebot_sql.py   # usado por load-typebot-flow.sh
├── typebot/
│   ├── flow-template.json        # fluxo completo, pronto (groups/edges/variables/events)
│   └── build_flow.py             # script que gerou o flow-template.json — edite e rode de novo para customizar
├── chatwoot/
│   └── Dockerfile
└── backend/
    ├── Dockerfile
    ├── package.json / tsconfig.json
    └── src/
        ├── index.ts
        ├── config/index.ts
        ├── types/index.ts
        ├── session/redis.ts        # sessão da ponte (não mais o estado do flow)
        ├── providers/
        │   ├── types.ts             # interface WhatsAppProvider
        │   ├── evolution.provider.ts
        │   ├── meta.provider.ts
        │   └── index.ts             # factory (lê WHATSAPP_PROVIDER)
        ├── services/
        │   ├── glpi.service.ts       # reaproveitado do protótipo
        │   ├── chatwoot.service.ts   # reaproveitado do protótipo
        │   ├── chatwoot-db.service.ts# reaproveitado do protótipo
        │   └── typebot.service.ts    # cliente da Chat API do Typebot (novo)
        ├── bridge/
        │   └── typebot-bridge.ts     # roteamento WhatsApp <-> Typebot (novo)
        ├── routes/
        │   ├── api.routes.ts         # chamado pelo Typebot
        │   └── webhooks.routes.ts    # chamado pelos gateways/Chatwoot
        └── webhooks/
            └── chatwoot.webhook.ts   # adaptado do protótipo
```

## 7. Subindo o ambiente

Pré-requisitos: Docker + Docker Compose v2, GLPI com API REST habilitada,
conta Chatwoot (sobe junto via compose) e, dependendo do ambiente,
Evolution API (sobe via compose) ou credenciais Meta Cloud API já emitidas.

### Caminho recomendado: instalador interativo

```bash
git clone <este-repo> chatbot_glpi_typebot
cd chatbot_glpi_typebot
./scripts/install.sh
```

Ele pergunta cada variável (com orientação de onde conseguir), sobe tudo em
estágios, prepara o banco do Chatwoot sozinho e — depois que você fizer login
uma vez no builder do Typebot (necessário só para criar sua conta/workspace) —
**carrega automaticamente o fluxo completo** (`typebot/flow-template.json`:
identificação, menu, novo chamado, consultar chamados, onboarding, CSAT),
já publicado, sem precisar montar bloco por bloco. A seção 8 abaixo documenta
o que cada bloco faz, útil se você quiser customizar o fluxo depois.

### Caminho manual

```bash
git clone <este-repo> chatbot_glpi_typebot
cd chatbot_glpi_typebot

# Escolha o ambiente:
cp .env.testing.example .env       # homologação (Evolution API)
# ou
cp .env.production.example .env    # produção (Meta Cloud API)

# Preencha o .env (senhas, tokens GLPI/Chatwoot/Typebot/Meta)

./scripts/generate-init-db.sh

# Só no ambiente de testes, baixa o fonte da Evolution API:
./scripts/fetch-evolution-source.sh

# Testes (inclui Evolution API):
docker compose --profile testing up -d --build

# Produção (sem Evolution API):
docker compose up -d --build
```

Depois de subir (se for pelo caminho manual):

1. Acesse o Typebot Builder (`TYPEBOT_BUILDER_URL`, padrão `http://localhost:8081`),
   faça login uma vez (cria seu workspace) e rode `./scripts/load-typebot-flow.sh`
   para carregar o fluxo pronto — ou monte manualmente (seção 8) e publique,
   copiando `TYPEBOT_MAIN_ID` (o **publicId**, não o id interno — pegue em
   Share → link público, é o slug na URL) para o `.env`.
   Depois `docker compose up -d backend` para recarregar.
2. Configure o Chatwoot (conta, inbox, webhook para `http://backend:3000/webhook/chatwoot`) — ver seção 10.
3. Configure o gateway WhatsApp ativo — ver seção 9.
4. `curl http://localhost:3000/health` deve responder `{"status":"ok",...}`.

## 8. Como o fluxo do Typebot funciona

> `./scripts/install.sh` e `./scripts/load-typebot-flow.sh` já carregam este
> fluxo pronto e publicado automaticamente (fonte: `typebot/flow-template.json`,
> gerado por `typebot/build_flow.py`). O passo a passo abaixo documenta o que
> cada grupo faz — use como referência para customizar textos/lógica depois,
> não é mais necessário montar do zero na UI.

Fluxo único, dividido em grupos de blocos (use "Create a group" para cada
seção — facilita navegar). Sempre que o bloco pedir uma URL de API, use
`http://backend:3000` (nome do serviço no docker-compose; se o Typebot Viewer
rodar fora do compose, use a URL pública do backend).

> Não existe grupo de CSAT no fluxo — essa etapa é tratada inteiramente pela
> ponte (`bridge/typebot-bridge.ts`), fora do Typebot. Veja a seção 3.

### Grupo "Start" / Identificação

1. Bloco **Set variable**: `categoryId` = `26` (ou o ID da categoria que
   preferir). É a **única** configuração de categoria do bot — não existe
   `.env` nem config de backend para isso. Para trocar a categoria, edite
   esse bloco direto no builder e republique; não precisa reiniciar nada.
   Usada nos blocos de abertura de chamado dos grupos "Novo Chamado" e
   "Onboarding" logo abaixo (mesma categoria para os dois).
2. Bloco **Text bubble**: `👋 Olá! Eu sou o {{botName}}, assistente virtual de {{supportTeam}} da {{companyName}}!`
   (variáveis `botName`, `supportTeam`, `companyName` já chegam preenchidas —
   o backend as envia em `prefilledVariables` no `startChat`, vindas de
   `BOT_NAME`/`BOT_SUPPORT_TEAM`/`BOT_COMPANY_NAME`).
3. **Text bubble**: `🔐 Para começar, preciso te identificar. Informe seu e-mail corporativo:`
4. Bloco **Text input** → salvar em `email`.
5. Bloco **HTTP Request**: `POST http://backend:3000/api/auth/identify`, body
   `{ "email": "{{email}}" }`. Em "Save response into variables": `found` ←
   `found`, `glpiUserId` ← `glpiUserId`, `firstName` ← `firstName`, `fullName` ← `fullName`.
6. Bloco **Condition**: `found` igual a `false` → **Text bubble** `❌ E-mail {{email}} não encontrado no sistema.` → **End flow**.
   Caminho padrão (found = true) → **Text bubble** `✅ Olá, {{firstName}}! Identificado com sucesso.` → segue para o grupo "Menu".

### Grupo "Menu"

1. Bloco **Choice input** (não texto solto — vira lista/menu interativo no
   WhatsApp via `sendChoice`): título `Menu Principal`, opções:
   - `1` → "Abrir Novo Chamado"
   - `2` → "Consultar Meus Chamados"
   - `3` → "Onboarding / Primeiro Acesso"
   - `0` → "Sair"
   Salvar em `menuChoice`.
2. Bloco **Condition** com 4 ramos por `menuChoice`:
   - `1` → grupo "Novo Chamado"
   - `2` → grupo "Consultar Chamados"
   - `3` → grupo "Onboarding"
   - `0` → **Text bubble** `👋 Até logo! Se precisar de ajuda, é só chamar.` → **End flow**

### Grupo "Novo Chamado"

1. **Text bubble**: `📝 Vamos abrir um chamado! Informe um título resumido:`
2. **Text input** → `ticketTitle`
3. **Text bubble**: `📄 Agora descreva o problema com mais detalhes:`
4. **Text input** → `ticketDescription`
5. **HTTP Request**: `POST /api/tickets`, body:
   ```json
   { "title": "{{ticketTitle}}", "description": "{{ticketDescription}}", "glpiUserId": {{glpiUserId}}, "categoryId": {{categoryId}} }
   ```
   Salvar `ticketId` ← `ticketId`, `ticketUrl` ← `ticketUrl`.
6. **Text bubble**: `✅ Chamado #{{ticketId}} aberto com sucesso!\n📌 {{ticketTitle}}\n🔗 {{ticketUrl}}`
7. **HTTP Request**: `POST /api/handoff`, body:
    ```json
    {
      "phone": "{{phone}}", "name": "{{fullName}}", "email": "{{email}}",
      "isAnonymous": false, "ticketId": {{ticketId}}, "ticketUrl": "{{ticketUrl}}",
      "subject": "{{ticketTitle}}", "description": "{{ticketDescription}}"
    }
    ```
8. **Text bubble**: `🤝 Você foi transferido para um analista. Pode continuar enviando mensagens aqui.`
9. **End flow** — a partir daqui a ponte assume o modo HANDOFF; o Typebot só
   volta a falar com o usuário quando o Chatwoot resolver a conversa (a
   pergunta de CSAT é enviada direto pela ponte, fora do Typebot — veja a
   seção 3 e o bloco "CSAT" mais abaixo).

### Grupo "Consultar Chamados"

1. **Condition**: `glpiUserId` vazio → **Text bubble** aviso → volta ao "Menu".
2. **Text bubble**: `🔍 Buscando seus chamados...`
3. **HTTP Request**: `GET /api/tickets?glpiUserId={{glpiUserId}}&phone={{phone}}`.
   Salvar `summary` ← `ticketsSummary`, `count` ← `ticketsCount`.
4. **Text bubble**: `{{ticketsSummary}}`
5. **Condition** `ticketsCount = 0` → volta ao "Menu". Senão:
6. **Text input** (aceita "0" ou o número do chamado) → `ticketChoice`
7. **Condition** `ticketChoice = 0` → volta ao "Menu". Senão:
8. **HTTP Request**: `POST /api/tickets/select`, body `{ "phone": "{{phone}}", "choice": {{ticketChoice}} }`.
   Salvar `found` ← `ticketFound`, `detail` ← `ticketDetail`.
9. **Condition** `ticketFound = true` → **Text bubble** `{{ticketDetail}}`, senão **Text bubble** `❌ Opção inválida.`
   → volta ao passo 6 (loop até digitar `0`).

### Grupo "Onboarding"

1. **Text bubble**: `🆕 Onboarding - Primeiro Acesso\n\nDescreva brevemente o que você precisa para configurar seu acesso:`
2. **Text input** → `onboardingDescription`
3. **HTTP Request**: `POST /api/tickets`, body
   `{ "title": "Onboarding - Primeiro Acesso", "description": "{{onboardingDescription}}", "glpiUserId": {{glpiUserId}}, "categoryId": {{categoryId}} }`
   (mesma categoria do grupo "Novo Chamado" — não existe categoria separada
   para onboarding; o que diferencia esse chamado é só o título fixo).
   Salvar `ticketId`, `ticketUrl`.
4. **Text bubble**: `✅ Chamado de Onboarding #{{ticketId}} aberto!\n🔗 {{ticketUrl}}`
5. **HTTP Request**: `POST /api/handoff` (mesmo formato do grupo "Novo Chamado", com `subject: "Onboarding - Primeiro Acesso"`).
6. **Text bubble** de transferência → **End flow**.

### CSAT (não existe como grupo — vive só na ponte)

A API pública do Typebot (`POST /v1/typebots/{publicId}/startChat`) não aceita
retomar uma sessão a partir de um grupo específico — `startGroupId`/`startFrom`
só funcionam para o bloco lógico interno "Jump", usado dentro de uma sessão já
em andamento, não pela API HTTP de start. Por isso a pesquisa de satisfação é
tratada inteiramente em `backend/src/bridge/typebot-bridge.ts`, sem passar
pelo Typebot:

1. Quando o Chatwoot webhook recebe uma conversa marcada como `resolved`,
   `resumeAtCsat(phone)` seta `session.mode = 'CSAT'` no Redis e envia
   `⭐ Pesquisa de satisfação\n\nDe 1 a 10, como você avalia o atendimento que
   recebeu?` direto via `provider.sendText()`.
2. A próxima mensagem do usuário nessa sessão é interceptada em
   `handleInboundMessage()` (checa `session.mode === 'CSAT'` **antes** de
   chamar o Typebot) e vai para `handleCsatReply()`: valida nota 1–10, envia
   agradecimento, grava nota como nota privada na conversa do Chatwoot e
   insere direto na tabela `csat_survey_responses` via
   `chatwoot-db.service.ts` (`CHATWOOT_DB_*` no `.env`).
3. `session.mode` volta para `BOT` ao final, liberando a sessão para o
   Typebot normalmente na próxima mensagem.

Esse passo inteiro pode ser desligado com `CSAT_ENABLED=false` no `.env`
(perguntado também pelo `install.sh`) — com CSAT desabilitado, `resumeAtCsat`
apenas volta a sessão para `BOT` sem perguntar nada.

## 9. Configurando cada provedor WhatsApp

### Evolution API (testes)

1. `./scripts/fetch-evolution-source.sh` e `docker compose --profile testing up -d evolution-api`.
2. Acesse `http://localhost:8080/manager`, crie uma instância com o nome de
   `EVOLUTION_INSTANCE` e escaneie o QR Code.
3. O webhook global já vem configurado pelo compose
   (`WEBHOOK_GLOBAL_URL: http://backend:3000/webhook/whatsapp`) — não precisa
   configurar nada manualmente no painel.
4. Confirme: `curl http://localhost:8080/instance/fetchInstances -H "apikey: $EVOLUTION_API_KEY"` → `connectionStatus: open`.

### Meta Cloud API (produção)

1. Crie um App em [developers.facebook.com](https://developers.facebook.com/) do tipo "Business", adicione o produto **WhatsApp**.
2. Em **WhatsApp → API Setup**, anote `META_PHONE_NUMBER_ID` e `META_WABA_ID`.
3. Gere um **token permanente** (não o de 24h do painel de testes): crie um
   System User no Business Manager, atribua o WABA/App a ele, gere um token
   com escopo `whatsapp_business_messaging` + `whatsapp_business_management`.
4. Em **App Settings → Basic**, copie a **App Secret** → `META_APP_SECRET`.
5. Defina `META_VERIFY_TOKEN` livremente no `.env` e configure o webhook em
   **WhatsApp → Configuration → Webhook**: URL `https://<seu-backend>/webhook/whatsapp`,
   Verify Token = mesmo valor de `META_VERIFY_TOKEN`. Assine os campos `messages`.
6. **Templates de mensagem** — obrigatórios para (re)iniciar conversa fora da
   janela de 24h (ex: avisar sobre um novo atendimento depois de muito tempo
   sem interação). Crie em **WhatsApp Manager → Message Templates**:
   - Nome: o mesmo de `META_WELCOME_TEMPLATE_NAME` (padrão `boas_vindas_suporte`)
   - Categoria: Utility
   - Idioma: `pt_BR` (ou o de `META_WELCOME_TEMPLATE_LANGUAGE`)
   - Corpo sugerido: `Olá! Aqui é o {{1}}, assistente de {{2}}. Como posso te ajudar hoje?`
   - Envie para aprovação — normalmente leva minutos a poucas horas.
7. Verificação de negócio (Business Verification) no Meta Business Manager é
   pré-requisito para volumes de mensagem maiores — inicie esse processo com
   antecedência (pode levar dias).

## 10. Chatwoot: inbox para cada canal

- **Evolution API**: crie a inbox em Chatwoot como **API** genérica (não há
  integração nativa "Evolution" no Chatwoot open-source) — a ponte já faz o
  papel de conectar as duas pontas via `/api/handoff` e o proxy no webhook.
  Configure o webhook do Chatwoot (Settings → Integrations → Webhooks) para
  `http://backend:3000/webhook/chatwoot`, eventos `message_created` e
  `conversation_status_changed`.
- **Meta Cloud API**: o Chatwoot **tem integração nativa "WhatsApp Cloud"**
  (Settings → Inboxes → Add Inbox → WhatsApp → escolher "Cloud API"), pedindo
  `Phone number ID` e `Access token` da Meta. Ainda assim, mantenha o fluxo de
  identificação/menu/chamados no Typebot: use a inbox nativa do Chatwoot
  **apenas a partir do momento do handoff** (é a mesma inbox de destino usada
  pela chamada `/api/handoff`), configurando o mesmo `CHATWOOT_INBOX_ID` no
  `.env` de produção. O webhook (`message_created`/`conversation_status_changed`)
  continua apontando para `http://backend:3000/webhook/chatwoot` do mesmo jeito.

Em ambos os casos, `CHATWOOT_INBOX_ID` no `.env` deve ser o ID da inbox criada.

## 11. Checklist de migração testes → produção

- [ ] Conta Meta Business verificada e WABA aprovado (ver seção 9)
- [ ] Número de telefone de produção registrado na Meta Cloud API (diferente do número de testes na Evolution)
- [ ] Templates de mensagem aprovados no Meta Business Manager
- [ ] Token permanente (System User) gerado — **não** o token de 24h do painel de testes
- [ ] `.env.production` preenchido e copiado para `.env`; `WHATSAPP_PROVIDER=meta`
- [ ] Webhook configurado no painel Meta apontando para o backend de produção, com `META_VERIFY_TOKEN` validado (handshake `GET` retornando 200)
- [ ] `META_APP_SECRET` configurado — confirme que `validateWebhookSignature` está rejeitando payloads sem assinatura válida (teste com uma requisição forjada)
- [ ] Inbox do Chatwoot recriada como "WhatsApp Cloud API" nativa (ou reaproveitada, se o `CHATWOOT_INBOX_ID` for o mesmo)
- [ ] `TYPEBOT_MAIN_ID` conferido (pode mudar se o fluxo for republicado)
- [ ] Rodar uma conversa de ponta a ponta em produção *antes* de divulgar o número: identificação → menu → abertura de chamado → handoff → resolução → CSAT
- [ ] Confirmar rate limits do número de produção (tier de mensageria) suportam o volume esperado
- [ ] Container `evolution-api` **não** deve estar rodando em produção (não usar `--profile testing`)
- [ ] Verificar se `GLPI_URL`/tokens de produção são os corretos (não os de homologação)

## 12. O que falta configurar manualmente

Não dá para automatizar 100% via código — o que ainda precisa ser feito por
você:

**No builder visual do Typebot:**
- Fazer login uma vez (login por magic link/SMTP ou OAuth — confira a documentação
  oficial de self-hosting para a versão instalada). É o único passo que precisa
  de uma pessoa de verdade — cria a conta/workspace que o fluxo é anexado.
  `./scripts/install.sh` (ou `./scripts/load-typebot-flow.sh` isoladamente) já
  carrega e publica o fluxo completo depois disso, preenchendo `TYPEBOT_MAIN_ID`
  no `.env` sozinho.
- Ajustar textos/emojis/tom de voz como preferir (esse é o ganho principal da
  migração) — edite direto no builder, ou ajuste `typebot/build_flow.py` e rode
  `./scripts/load-typebot-flow.sh` de novo para reaplicar.
- Conferir/trocar o ID da categoria do GLPI no bloco **Set variable**
  (`categoryId`) logo no início do grupo "Identificação" — vem com um valor
  de exemplo (`26`); não é perguntado pelo `install.sh` nem existe no `.env`,
  é 100% configuração do fluxo (ver seção 8).

**No painel Meta Business / Meta for Developers (produção):**
- Criar/verificar a conta Business e o WABA
- Registrar o número de telefone de produção
- Gerar o token permanente (System User) e a App Secret
- Criar e aguardar aprovação dos templates de mensagem
- Configurar o webhook com o Verify Token e assinar o campo `messages`
- Iniciar a verificação de negócio (Business Verification), se ainda não houver

**No Chatwoot:**
- Criar a conta/admin inicial (`docker compose exec chatwoot-web bundle exec rails db:chatwoot_prepare` na primeira subida, se necessário)
- Criar a inbox (API genérica para Evolution, ou "WhatsApp Cloud API" nativa para Meta)
- Configurar o webhook apontando para o backend

**Geral:**
- Gerar e guardar com segurança todas as senhas/segredos do `.env` (Postgres, Redis, Chatwoot `SECRET_KEY_BASE`, `TYPEBOT_ENCRYPTION_SECRET`)
- Definir estratégia de backup dos volumes Docker (Postgres principalmente)
