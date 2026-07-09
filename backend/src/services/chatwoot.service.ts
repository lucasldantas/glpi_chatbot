import axios from 'axios';
import FormData from 'form-data';
import { config } from '../config';
import type { ChatwootContact, ChatwootConversation, ConversationMessage } from '../types';

// Reaproveitado do protótipo sem alteração de lógica — o handoff continua
// sendo feito pelo Chatwoot, só quem aciona muda (antes era new-ticket.flow.ts,
// agora é a rota POST /api/handoff chamada pelo Typebot).

const http = axios.create({
  baseURL: `${config.chatwoot.url}/api/v1/accounts/${config.chatwoot.accountId}`,
  headers: {
    api_access_token: config.chatwoot.apiToken,
    'Content-Type': 'application/json',
  },
  timeout: 15_000,
});

// ─── Contatos ─────────────────────────────────────────────────────────────────

export async function findOrCreateContact(
  phone: string,
  name: string,
  email?: string,
): Promise<ChatwootContact> {
  const clean = phone.replace(/\D/g, '');
  const searchRes = await http.get<{ payload: ChatwootContact[] }>('/contacts/search', {
    params: { q: clean, include_contacts: true },
  });

  const existing = searchRes.data.payload?.find(
    (c) => c.phone_number?.replace(/\D/g, '') === clean,
  );

  if (existing) {
    if (existing.name !== name) {
      await http.put(`/contacts/${existing.id}`, { name, email });
    }
    return existing;
  }

  // POST /contacts devolve o contato dentro de payload.contact, não no
  // nível raiz da resposta (diferente de /contacts/search, que devolve
  // payload como array direto).
  const createRes = await http.post<{ payload: { contact: ChatwootContact } }>(
    '/contacts',
    { name, phone_number: `+${clean}`, email: email ?? undefined },
  );

  return createRes.data.payload.contact;
}

// ─── Conversas ────────────────────────────────────────────────────────────────

export interface CreateConversationInput {
  contactId: number;
  additionalAttributes?: Record<string, unknown>;
}

export async function createConversation(
  input: CreateConversationInput,
): Promise<ChatwootConversation> {
  const { data } = await http.post<ChatwootConversation>('/conversations', {
    inbox_id: config.chatwoot.inboxId,
    contact_id: input.contactId,
    additional_attributes: input.additionalAttributes,
  });
  return data;
}

// ─── Mensagens ────────────────────────────────────────────────────────────────

export async function sendBotMessage(
  conversationId: number,
  content: string,
  isPrivate = false,
): Promise<number | null> {
  const { data } = await http.post<{ id: number }>(`/conversations/${conversationId}/messages`, {
    content,
    message_type: 'outgoing',
    private: isPrivate,
  });
  return data?.id ?? null;
}

export async function getConversationContactId(conversationId: number): Promise<number | null> {
  const { data } = await http.get<{ meta?: { sender?: { id?: number } } }>(
    `/conversations/${conversationId}`,
  );
  return data?.meta?.sender?.id ?? null;
}

// Usado para preencher assigned_agent_id no relatório de CSAT (ver
// chatwoot-db.service.ts) — sem isso a linha não aparece na lista detalhada
// do relatório de CSAT no Chatwoot, só no resumo agregado.
export async function getConversationAssigneeId(conversationId: number): Promise<number | null> {
  const { data } = await http.get<{ meta?: { assignee?: { id?: number } } }>(
    `/conversations/${conversationId}`,
  );
  return data?.meta?.assignee?.id ?? null;
}

// Usado para saber em qual chamado do GLPI inserir a transcrição ao resolver
// a conversa — o ID é gravado aqui na criação da conversa (ver POST /api/handoff).
export async function getConversationTicketId(conversationId: number): Promise<number | null> {
  const { data } = await http.get<{ additional_attributes?: { glpi_ticket_id?: number } }>(
    `/conversations/${conversationId}`,
  );
  return data?.additional_attributes?.glpi_ticket_id ?? null;
}

export async function sendIncomingMessage(
  conversationId: number,
  content: string,
): Promise<void> {
  await http.post(`/conversations/${conversationId}/messages`, {
    content,
    message_type: 'incoming',
  });
}

export async function sendIncomingMessageWithFile(
  conversationId: number,
  base64: string,
  mimetype: string,
  filename: string,
  caption?: string,
): Promise<void> {
  const buffer = Buffer.from(base64, 'base64');

  const form = new FormData();
  form.append('message_type', 'incoming');
  form.append('attachments[]', buffer, { filename, contentType: mimetype });
  if (caption) form.append('content', caption);

  await http.post(`/conversations/${conversationId}/messages`, form, {
    headers: form.getHeaders(),
  });
}

// ─── Notas / contexto ─────────────────────────────────────────────────────────

export async function addNote(conversationId: number, note: string): Promise<void> {
  await http.post(`/conversations/${conversationId}/messages`, {
    content: note,
    message_type: 'activity',
    private: true,
  });
}

// ─── Status ───────────────────────────────────────────────────────────────────

export async function resolveConversation(conversationId: number): Promise<void> {
  await http.patch(`/conversations/${conversationId}`, { status: 'resolved' });
}

// ─── Histórico de mensagens ───────────────────────────────────────────────────
// Usado para montar a transcrição inserida no chamado do GLPI ao resolver a
// conversa (ver webhooks/chatwoot.webhook.ts).

export async function getConversationMessages(
  conversationId: number,
): Promise<ConversationMessage[]> {
  const { data } = await http.get<{ payload: ConversationMessage[] }>(
    `/conversations/${conversationId}/messages`,
  );
  return data?.payload ?? [];
}
