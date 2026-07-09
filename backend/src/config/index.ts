function required(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`Variável de ambiente obrigatória não definida: ${key}`);
  return value;
}

function optional(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

const whatsappProvider = optional('WHATSAPP_PROVIDER', 'evolution') as 'evolution' | 'meta';

export const config = {
  port: parseInt(optional('PORT', '3000'), 10),
  nodeEnv: optional('NODE_ENV', 'development'),

  redis: {
    url: required('REDIS_URL'),
    sessionTtlSeconds: parseInt(optional('SESSION_TTL_SECONDS', '3600'), 10),
  },

  whatsapp: {
    // 'evolution' (homologação) ou 'meta' (produção) — troca só por variável de ambiente
    provider: whatsappProvider,

    evolution: {
      url: optional('EVOLUTION_URL', ''),
      apiKey: optional('EVOLUTION_API_KEY', ''),
      instance: optional('EVOLUTION_INSTANCE', ''),
    },

    meta: {
      // Meta Cloud API (WhatsApp Business Platform)
      graphApiVersion: optional('META_GRAPH_API_VERSION', 'v21.0'),
      phoneNumberId: optional('META_PHONE_NUMBER_ID', ''),
      wabaId: optional('META_WABA_ID', ''),
      accessToken: optional('META_ACCESS_TOKEN', ''),
      // Token que a Meta envia no handshake GET do webhook (hub.verify_token)
      verifyToken: optional('META_VERIFY_TOKEN', ''),
      // App Secret — usado para validar a assinatura X-Hub-Signature-256 dos webhooks
      appSecret: optional('META_APP_SECRET', ''),
      // Nome do template aprovado para reabrir a janela de 24h (ex: boas-vindas)
      welcomeTemplateName: optional('META_WELCOME_TEMPLATE_NAME', 'boas_vindas_suporte'),
      welcomeTemplateLanguage: optional('META_WELCOME_TEMPLATE_LANGUAGE', 'pt_BR'),
    },
  },

  glpi: {
    url: required('GLPI_URL'),
    appToken: required('GLPI_APP_TOKEN'),
    userToken: required('GLPI_USER_TOKEN'),
    // Categoria do chamado NÃO é configurada aqui — vive inteiramente no
    // fluxo do Typebot (bloco "Set variable" no início do grupo
    // "Identificação", variável `categoryId`), editável direto no builder
    // sem precisar mexer no .env nem reiniciar o backend. O bloco de
    // HTTP Request de abertura de chamado já manda esse valor no body.
  },

  chatwoot: {
    url: required('CHATWOOT_URL'),
    apiToken: required('CHATWOOT_API_TOKEN'),
    accountId: parseInt(required('CHATWOOT_ACCOUNT_ID'), 10),
    inboxId: parseInt(required('CHATWOOT_INBOX_ID'), 10),
    webhookSecret: optional('CHATWOOT_WEBHOOK_SECRET', ''),
  },

  typebot: {
    // URL pública do Typebot Viewer (engine que roda os fluxos)
    viewerUrl: required('TYPEBOT_VIEWER_URL'),
    // ID público do fluxo principal (identification -> menu -> ... -> handoff).
    // Opcional no boot: só existe depois que o fluxo é montado e publicado no
    // builder. Sem ele o backend sobe normalmente e serve as rotas /api/* (é
    // o que os blocos HTTP Request do Typebot chamam enquanto você monta o
    // fluxo) — só a ponte de WhatsApp (bridge/typebot-bridge.ts) não funciona
    // até essa variável ser preenchida.
    mainTypebotId: optional('TYPEBOT_MAIN_ID', ''),
    apiTimeoutMs: parseInt(optional('TYPEBOT_API_TIMEOUT_MS', '15000'), 10),
  },

  bot: {
    companyName: optional('BOT_COMPANY_NAME', 'nossa empresa'),
    botName: optional('BOT_NAME', 'Assistente'),
    supportTeam: optional('BOT_SUPPORT_TEAM', 'Suporte TI'),
  },

  // Pesquisa de satisfação pós-handoff. Roda direto na ponte (fora do
  // Typebot — ver bridge/typebot-bridge.ts), então liga/desliga aqui, não no
  // builder visual.
  csat: {
    enabled: optional('CSAT_ENABLED', 'true') === 'true',
  },

  // Avisos de inatividade — ver session/idle-sweep.ts. Só se aplicam a
  // sessões em modo BOT (conversa parada no meio do fluxo do Typebot).
  idle: {
    enabled: optional('IDLE_NUDGE_ENABLED', 'true') === 'true',
    nudge1Minutes: parseInt(optional('IDLE_NUDGE_1_MINUTES', '10'), 10),
    nudge2Minutes: parseInt(optional('IDLE_NUDGE_2_MINUTES', '20'), 10),
    closeMinutes: parseInt(optional('IDLE_CLOSE_MINUTES', '30'), 10),
    sweepIntervalSeconds: parseInt(optional('IDLE_SWEEP_INTERVAL_SECONDS', '60'), 10),
  },
} as const;
