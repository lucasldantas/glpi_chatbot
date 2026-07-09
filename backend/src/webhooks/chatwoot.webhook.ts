import type { Request, Response } from 'express';
import axios from 'axios';
import { config } from '../config';
import { getWhatsAppProvider } from '../providers';
import * as sessionStore from '../session/redis';
import * as bridge from '../bridge/typebot-bridge';
import * as chatwootService from '../services/chatwoot.service';
import * as glpi from '../services/glpi.service';
import type { ChatwootWebhookPayload } from '../types';

// Adaptado do protótipo (bot/src/webhooks/chatwoot.webhook.ts). A única
// mudança de lógica: ao resolver a conversa, em vez de escrever direto no
// Redis o estado "WAITING_CSAT" e mandar texto solto, chama bridge.resumeAtCsat
// para retomar o fluxo do Typebot no grupo de CSAT (editável visualmente).
// Também insere a transcrição do atendimento + anexos no chamado do GLPI
// vinculado, se houver (ver attachTranscriptToTicket abaixo).

export async function handleChatwootWebhook(req: Request, res: Response): Promise<void> {
  res.sendStatus(200);

  const payload = req.body as ChatwootWebhookPayload;
  const provider = getWhatsAppProvider();

  // ─── Agente humano enviou mensagem → encaminhar ao WhatsApp ─────────────────
  if (
    payload.event === 'message_created' &&
    payload.message_type === 'outgoing' &&
    (payload.sender?.type === 'user' || payload.sender?.type === 'agent')
  ) {
    const phone = extractPhoneFromConversation(payload);
    if (!phone) return;

    const session = await sessionStore.getSession(phone);
    if (session?.mode !== 'HANDOFF') return;

    if (payload.content) {
      await provider.sendText(phone, payload.content).catch(console.error);
    }

    for (const att of payload.attachments ?? []) {
      const downloaded = await downloadChatwootAttachment(att.data_url);
      if (!downloaded) continue;

      const type = chatwootFileTypeToMediaType(att.file_type);
      const fileName = att.file_name || att.data_url.split('/').pop()?.split('?')[0] || `arquivo.${att.file_type}`;
      await provider.sendMedia(phone, {
        type,
        base64: downloaded.base64,
        mimetype: downloaded.mimetype,
        filename: fileName,
      }).catch((err) => {
        console.error('[ChatWoot WH] sendMedia erro:', err?.response?.data ?? err?.message);
      });
    }

    return;
  }

  // ─── Conversa resolvida → retoma o Typebot no grupo de CSAT ─────────────────
  if (payload.event === 'conversation_status_changed' && payload.status === 'resolved') {
    const conversationId = payload.id;

    let phone = payload.meta?.sender?.phone_number?.replace(/\D/g, '') ?? null;
    if (!phone && conversationId) {
      phone = await sessionStore.getPhoneByConversation(conversationId);
    }

    console.log('[ChatWoot WH] conversa resolvida — conv_id:', conversationId, 'phone:', phone);
    if (!phone) return;

    await bridge.resumeAtCsat(phone).catch(console.error);

    if (conversationId) {
      setImmediate(() => attachTranscriptToTicket(conversationId));
    }
  }
}

// ─── Transcrição + anexos → chamado do GLPI ────────────────────────────────
// Ao resolver a conversa, copia o histórico (texto + mídia trocados) para
// dentro do chamado vinculado, como followup privado (só a equipe de TI vê).
// Roda em segundo plano (setImmediate) para não atrasar a resposta do
// webhook — o Chatwoot não precisa esperar isso terminar.

async function attachTranscriptToTicket(conversationId: number): Promise<void> {
  try {
    const ticketId = await chatwootService.getConversationTicketId(conversationId);
    if (!ticketId) {
      console.log('[Transcrição] conversa', conversationId, 'sem chamado GLPI vinculado — pulando');
      return;
    }

    const messages = await chatwootService.getConversationMessages(conversationId);
    // Só mensagens reais da conversa (usuário/agente) — exclui notas privadas
    // (ex: a nota de vínculo do chamado) e atividades do sistema (ex: "fulano
    // assumiu essa conversa").
    const relevant = messages.filter((m) => !m.private && (m.message_type === 0 || m.message_type === 1));
    if (relevant.length === 0) {
      console.log('[Transcrição] conversa', conversationId, 'sem mensagens relevantes — pulando');
      return;
    }

    const lines = relevant.map((m) => {
      const sender = m.message_type === 0 ? 'Usuário' : 'Analista';
      const text = m.content?.trim() ?? '';
      const attachmentNote = (m.attachments?.length ?? 0) > 0 ? ` [${m.attachments!.length} anexo(s)]` : '';
      return `${sender}: ${text}${attachmentNote}`.trim();
    });

    const transcript = `📋 Transcrição do atendimento via WhatsApp (Chatwoot, conversa #${conversationId}):\n\n${lines.join('\n')}`;
    await glpi.addTicketFollowup(ticketId, transcript);
    console.log('[Transcrição] followup inserido no chamado', ticketId);

    let attached = 0;
    for (const m of relevant) {
      for (const att of m.attachments ?? []) {
        const downloaded = await downloadChatwootAttachment(att.data_url);
        if (!downloaded) continue;

        const ext = downloaded.mimetype.split('/')[1]?.split(';')[0] || 'bin';
        const filename = att.file_name || `anexo-${attached + 1}.${ext}`;
        await glpi.attachDocumentToTicket(ticketId, downloaded.base64, downloaded.mimetype, filename).catch((err) => {
          console.error('[Transcrição] erro ao anexar arquivo ao chamado:', err);
        });
        attached++;
      }
    }
    if (attached > 0) {
      console.log('[Transcrição]', attached, 'anexo(s) copiado(s) para o chamado', ticketId);
    }
  } catch (err) {
    console.error('[Transcrição] erro ao processar conversa', conversationId, err);
  }
}

function extractPhoneFromConversation(payload: ChatwootWebhookPayload): string | null {
  const phoneRaw = payload.conversation?.meta?.sender?.phone_number ?? payload.conversation?.contact_inbox?.source_id;
  if (!phoneRaw) return null;
  return phoneRaw.replace(/\D/g, '');
}

function chatwootFileTypeToMediaType(fileType: string): 'image' | 'video' | 'document' | 'audio' {
  if (fileType === 'image') return 'image';
  if (fileType === 'video') return 'video';
  if (fileType === 'audio') return 'audio';
  return 'document';
}

async function downloadChatwootAttachment(externalUrl: string): Promise<{ base64: string; mimetype: string } | null> {
  try {
    const internalUrl = externalUrl.replace(/^https?:\/\/[^/]+/, config.chatwoot.url);
    const response = await axios.get<ArrayBuffer>(internalUrl, {
      responseType: 'arraybuffer',
      headers: { api_access_token: config.chatwoot.apiToken },
      timeout: 15_000,
    });
    const mimetype = (response.headers['content-type'] as string) || 'application/octet-stream';
    return { base64: Buffer.from(response.data).toString('base64'), mimetype };
  } catch (err) {
    console.error('[ChatWoot WH] erro ao baixar anexo:', err);
    return null;
  }
}
