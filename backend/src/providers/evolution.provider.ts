import axios from 'axios';
import { config } from '../config';
import type { DownloadedMedia, NormalizedInboundMessage, NormalizedMedia } from '../types';
import type { ChoiceOption, OutboundMedia, WhatsAppProvider } from './types';

// Gateway usado em ambiente de testes/homologação (Evolution API v2, Baileys).
// Reaproveita quase 100% da lógica de bot/src/services/evolution.service.ts
// do protótipo — só foi reorganizado atrás da interface WhatsAppProvider.

function extractPhone(remoteJid: string): string {
  return remoteJid.replace('@s.whatsapp.net', '').replace('@g.us', '');
}

function toJid(phone: string): string {
  const clean = phone.replace(/\D/g, '');
  return `${clean}@s.whatsapp.net`;
}

interface EvolutionMessageContent {
  conversation?: string;
  extendedTextMessage?: { text: string };
  buttonsResponseMessage?: { selectedButtonId: string };
  listResponseMessage?: { singleSelectReply: { selectedRowId: string } };
  imageMessage?: { mimetype: string; caption?: string };
  videoMessage?: { mimetype: string; caption?: string };
  audioMessage?: { mimetype: string };
  documentMessage?: { mimetype: string; title?: string; fileName?: string; caption?: string };
  stickerMessage?: { mimetype: string };
  pttMessage?: { mimetype: string };
}

interface EvolutionWebhookPayload {
  event: string;
  instance: string;
  data: {
    key: { remoteJid: string; fromMe: boolean; id: string };
    pushName?: string;
    message?: EvolutionMessageContent;
    messageTimestamp?: number;
  };
}

function extractText(message?: EvolutionMessageContent): string | undefined {
  if (!message) return undefined;
  return (
    message.conversation ??
    message.extendedTextMessage?.text ??
    message.buttonsResponseMessage?.selectedButtonId ??
    message.listResponseMessage?.singleSelectReply?.selectedRowId ??
    undefined
  );
}

function extractMedia(
  message: EvolutionMessageContent | undefined,
  key: { remoteJid: string; fromMe: boolean; id: string },
): NormalizedMedia | undefined {
  if (!message) return undefined;
  // providerRef precisa levar tanto `key` quanto `message` — a Evolution API
  // exige os dois para reconstruir e baixar a mídia original via
  // getBase64FromMediaMessage. Faltando o `key`, ela rejeita com 400.
  const providerRef = { key, message };
  if (message.imageMessage) {
    return { type: 'image', mimetype: message.imageMessage.mimetype, filename: 'imagem.jpg', caption: message.imageMessage.caption, providerRef };
  }
  if (message.videoMessage) {
    return { type: 'video', mimetype: message.videoMessage.mimetype, filename: 'video.mp4', caption: message.videoMessage.caption, providerRef };
  }
  if (message.audioMessage || message.pttMessage) {
    const mimetype = message.audioMessage?.mimetype ?? message.pttMessage?.mimetype ?? 'audio/ogg';
    return { type: 'audio', mimetype, filename: 'audio.ogg', providerRef };
  }
  if (message.documentMessage) {
    return {
      type: 'document',
      mimetype: message.documentMessage.mimetype,
      filename: message.documentMessage.fileName ?? message.documentMessage.title ?? 'documento',
      caption: message.documentMessage.caption,
      providerRef,
    };
  }
  if (message.stickerMessage) {
    return { type: 'sticker', mimetype: message.stickerMessage.mimetype, filename: 'sticker.webp', providerRef };
  }
  return undefined;
}

export function createEvolutionProvider(): WhatsAppProvider {
  const http = axios.create({
    baseURL: config.whatsapp.evolution.url,
    headers: {
      apikey: config.whatsapp.evolution.apiKey,
      'Content-Type': 'application/json',
    },
    timeout: 15_000,
  });
  const { instance } = config.whatsapp.evolution;

  return {
    name: 'evolution',

    async sendText(to, text) {
      await http.post(`/message/sendText/${instance}`, { number: to, text });
    },

    async sendMedia(to, media: OutboundMedia) {
      if (media.type === 'audio') {
        await http.post(`/message/sendWhatsAppAudio/${instance}`, {
          number: to,
          audio: media.base64,
          encoding: true,
        });
        return;
      }
      await http.post(`/message/sendMedia/${instance}`, {
        number: to,
        mediatype: media.type,
        mimetype: media.mimetype,
        media: media.base64,
        caption: media.caption ?? '',
        fileName: media.filename ?? '',
      });
    },

    async sendChoice(to, title, options: ChoiceOption[]) {
      // Texto simples numerado em vez de lista interativa nativa (WEBHOOK 400
      // "this.isZero is not a function" — bug conhecido do Baileys/Evolution
      // API para mensagens de lista interativa). O rótulo de cada opção já
      // vem com o prefixo numérico (ex: "1️⃣ Abrir Novo Chamado"), então o
      // usuário digita o número e o Typebot casa pelo campo "value" do item.
      const lines = [title, '', ...options.map((o) => o.label), '', 'Responda com o número da opção desejada:'];
      await http.post(`/message/sendText/${instance}`, { number: to, text: lines.join('\n') });
    },

    async sendTemplate(to, _templateName, _languageCode, params) {
      // Evolution API não tem restrição de janela de 24h nem templates
      // pré-aprovados — envia como texto livre normal.
      await this.sendText(to, params?.join(' ') ?? '');
    },

    async markAsRead(message: NormalizedInboundMessage) {
      const remoteJid = toJid(message.phone);
      await http.post(`/chat/markMessageAsRead/${instance}`, {
        readMessages: [{ remoteJid, id: message.providerMessageId, fromMe: false }],
      }).catch(() => undefined);
    },

    async downloadMedia(media: NormalizedMedia): Promise<DownloadedMedia | null> {
      try {
        const raw = media.providerRef as { key?: unknown; message?: unknown };
        const { data } = await http.post<{ base64: string; mimetype: string }>(
          `/chat/getBase64FromMediaMessage/${instance}`,
          { message: { key: raw.key, message: raw.message } },
        );
        if (!data?.base64) return null;
        const base64 = data.base64.replace(/^data:[^;]+;base64,/, '');
        return { base64, mimetype: data.mimetype };
      } catch (err) {
        console.error('[Evolution] downloadMedia erro:', err);
        return null;
      }
    },

    verifyWebhookHandshake() {
      // Evolution não faz handshake de verificação — o webhook é configurado
      // diretamente via API/painel com a apikey.
      return null;
    },

    validateWebhookSignature() {
      // Evolution não assina webhooks; a segurança vem da apikey na URL/config
      // e de o endpoint só ser alcançável dentro da rede docker/reverse proxy.
      return true;
    },

    parseWebhookPayload(body: unknown): NormalizedInboundMessage[] {
      const payload = body as EvolutionWebhookPayload;
      if (payload?.event !== 'messages.upsert') return [];

      const { key, message, pushName, messageTimestamp } = payload.data;
      if (key.fromMe) return [];
      if (key.remoteJid.includes('@g.us')) return []; // ignora grupos

      const text = extractText(message);
      const media = extractMedia(message, key);
      if (!text && !media) return [];

      return [{
        provider: 'evolution',
        providerMessageId: key.id,
        phone: extractPhone(key.remoteJid),
        pushName,
        text,
        media,
        timestamp: (messageTimestamp ?? Math.floor(Date.now() / 1000)) * 1000,
      }];
    },
  };
}
