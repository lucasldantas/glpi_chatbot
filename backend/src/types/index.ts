// ─── Sessão da ponte WhatsApp <-> Typebot (armazenada no Redis) ───────────────
//
// Ao contrário do protótipo, o estado da conversa (identification, menu,
// new-ticket, ...) não vive mais aqui — isso é responsabilidade do próprio
// Typebot (armazenado na sessão dele). Esta sessão guarda apenas o que a ponte
// precisa para rotear mensagens: qual sessão do Typebot está ativa, se a
// conversa está em atendimento humano (handoff) e os dados já capturados que
// os outros serviços (GLPI/Chatwoot) precisam.
//
// "CSAT" é uma exceção deliberada: a API pública do Typebot não permite
// retomar uma sessão a partir de um grupo específico (startGroupId só existe
// internamente, para o bloco "Jump"), então a pesquisa de satisfação pós-
// handoff é feita direto pela ponte (bypassando o Typebot), igual o protótipo
// original fazia.
export type BridgeMode = 'BOT' | 'HANDOFF' | 'CSAT';

export interface BridgeSession {
  phone: string;
  provider: 'evolution' | 'meta';
  mode: BridgeMode;
  typebotSessionId?: string;
  glpiUserId?: number;
  name?: string;
  email?: string;
  isAnonymous?: boolean;
  chatwootContactId?: number;
  chatwootConversationId?: number;
  lastActivityAt: number;
  // Mídia enviada durante o fluxo do Typebot (que não recebe arquivos do
  // WhatsApp diretamente), aguardando um chamado GLPI existir para ser
  // vinculada — ver bridge/typebot-bridge.ts e routes/api.routes.ts.
  pendingAttachments?: PendingAttachment[];
}

export interface PendingAttachment {
  base64: string;
  mimetype: string;
  filename: string;
}

// ─── Mensagens normalizadas — saem do WhatsAppProvider já no mesmo formato,
// independente de terem vindo da Evolution API ou da Meta Cloud API ─────────

export interface NormalizedMedia {
  type: 'image' | 'video' | 'audio' | 'document' | 'sticker';
  mimetype: string;
  filename: string;
  caption?: string;
  // Referência opaca ao provedor, usada depois para baixar o conteúdo real
  // via WhatsAppProvider.downloadMedia(ref)
  providerRef: unknown;
}

export interface NormalizedInboundMessage {
  provider: 'evolution' | 'meta';
  providerMessageId: string;
  phone: string; // apenas dígitos, com DDI
  pushName?: string;
  text?: string;
  media?: NormalizedMedia;
  timestamp: number;
}

export interface DownloadedMedia {
  base64: string;
  mimetype: string;
}

// ─── GLPI API ─────────────────────────────────────────────────────────────────

export interface GLPIUser {
  id: number;
  name: string;
  realname?: string;
  firstname?: string;
  email?: string;
}

export interface GLPITicket {
  id: number;
  name: string;
  content: string;
  status: number;
  date_creation: string;
  date_mod: string;
  users_id_lastupdater?: number;
}

export const TICKET_STATUS_LABEL: Record<number, string> = {
  1: 'Novo',
  2: 'Em andamento',
  3: 'Em andamento',
  4: 'Pendente',
  5: 'Resolvido',
  6: 'Fechado',
};

// ─── ChatWoot API ─────────────────────────────────────────────────────────────

export interface ChatwootContact {
  id: number;
  name: string;
  phone_number?: string;
  email?: string;
}

export interface ChatwootConversation {
  id: number;
  inbox_id: number;
  contact_id: number;
  status: string;
}

export interface ChatwootWebhookPayload {
  event: string;

  // Campos raiz — presentes em conversation_status_changed
  id?: number;
  status?: string;
  meta?: {
    sender?: { phone_number?: string; type?: string };
  };

  // Campos de message_created
  message_type?: string;
  content?: string;
  attachments?: Array<{
    id: number;
    file_type: 'image' | 'video' | 'audio' | 'file' | string;
    data_url: string;
    thumb_url?: string;
    file_name?: string;
  }>;
  sender?: {
    type: 'agent' | 'user' | 'agent_bot' | 'contact' | string;
  };
  conversation?: {
    id: number;
    status: string;
    meta?: {
      sender?: { phone_number?: string };
    };
    contact_inbox?: {
      source_id?: string;
    };
  };

  account?: { id: number };
}

export interface ConversationMessageAttachment {
  file_type: string; // 'image' | 'audio' | 'video' | 'file' | ...
  data_url: string;
  file_name?: string;
}

export interface ConversationMessage {
  content: string;
  message_type: number; // 0=incoming(usuário) 1=outgoing(agente) 2=activity(nota do sistema)
  private: boolean;
  attachments?: ConversationMessageAttachment[];
}

// ─── Typebot Chat API ─────────────────────────────────────────────────────────
// Contrato reduzido da API de chat do Typebot (self-hosted), usada pela ponte
// para dirigir a conversa. Ver bridge/typebot-bridge.ts.

export interface TypebotRichTextElement {
  type?: string;
  text?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  children?: TypebotRichTextElement[];
  url?: string;
}

export interface TypebotMessage {
  id: string;
  type: 'text' | 'image' | 'video' | 'audio' | 'embed' | string;
  content?: {
    richText?: TypebotRichTextElement[];
    url?: string;
  };
}

export interface TypebotChoiceItem {
  id: string;
  content: string;
}

export interface TypebotInput {
  id: string;
  type: 'choice input' | 'text input' | 'number input' | 'email input' | string;
  // "items" vem no nível raiz do input, não dentro de "options" (confirmado
  // contra a resposta real da Chat API — options só tem os campos abaixo).
  items?: TypebotChoiceItem[];
  options?: {
    buttonLabel?: string;
    isMultipleChoice?: boolean;
  };
}

export interface TypebotChatResponse {
  sessionId: string;
  messages: TypebotMessage[];
  input?: TypebotInput;
}
