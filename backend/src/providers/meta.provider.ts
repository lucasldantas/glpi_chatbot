import axios from 'axios';
import crypto from 'crypto';
import FormData from 'form-data';
import { config } from '../config';
import type { DownloadedMedia, NormalizedInboundMessage, NormalizedMedia } from '../types';
import type { ChoiceOption, OutboundMedia, WhatsAppProvider } from './types';

// API oficial do WhatsApp Business (Meta Cloud API) — usada em produção.
//
// Diferenças-chave em relação à Evolution API, todas isoladas aqui:
// - Autenticação: Bearer token (access token do app), não apikey.
// - Mídia: não aceita base64 direto — precisa fazer upload prévio (POST /media)
//   e referenciar pelo media id retornado. Mídia recebida também vem só como
//   media id, exigindo um GET adicional para obter a URL assinada antes do download.
// - Templates: mensagens fora da janela de 24h desde a última mensagem do
//   usuário SÓ podem ser enviadas usando um template pré-aprovado no Meta
//   Business Manager (sendTemplate). Dentro da janela, texto livre funciona normal.
// - Webhook: exige handshake de verificação (GET com hub.challenge) e assina
//   o corpo com X-Hub-Signature-256 (HMAC-SHA256 usando o App Secret).
// - Rate limits: por tier de qualidade/volume do número, controlados pela Meta
//   (não há um parâmetro local a configurar; ver checklist de produção em docs/ARCHITECTURE.md).

interface MetaTextMessage {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: { id: string; mime_type: string; caption?: string };
  video?: { id: string; mime_type: string; caption?: string };
  audio?: { id: string; mime_type: string };
  document?: { id: string; mime_type: string; filename?: string; caption?: string };
  sticker?: { id: string; mime_type: string };
  interactive?: {
    type: string;
    button_reply?: { id: string; title: string };
    list_reply?: { id: string; title: string };
  };
}

interface MetaWebhookPayload {
  object?: string;
  entry?: Array<{
    id: string;
    changes: Array<{
      field: string;
      value: {
        metadata?: { phone_number_id: string };
        contacts?: Array<{ profile?: { name?: string }; wa_id: string }>;
        messages?: MetaTextMessage[];
      };
    }>;
  }>;
}

function extractText(message: MetaTextMessage): string | undefined {
  if (message.text?.body) return message.text.body;
  if (message.interactive?.button_reply) return message.interactive.button_reply.id;
  if (message.interactive?.list_reply) return message.interactive.list_reply.id;
  return undefined;
}

function extractMedia(message: MetaTextMessage): NormalizedMedia | undefined {
  if (message.image) {
    return { type: 'image', mimetype: message.image.mime_type, filename: 'imagem.jpg', caption: message.image.caption, providerRef: message.image.id };
  }
  if (message.video) {
    return { type: 'video', mimetype: message.video.mime_type, filename: 'video.mp4', caption: message.video.caption, providerRef: message.video.id };
  }
  if (message.audio) {
    return { type: 'audio', mimetype: message.audio.mime_type, filename: 'audio.ogg', providerRef: message.audio.id };
  }
  if (message.document) {
    return { type: 'document', mimetype: message.document.mime_type, filename: message.document.filename ?? 'documento', caption: message.document.caption, providerRef: message.document.id };
  }
  if (message.sticker) {
    return { type: 'sticker', mimetype: message.sticker.mime_type, filename: 'sticker.webp', providerRef: message.sticker.id };
  }
  return undefined;
}

export function createMetaProvider(): WhatsAppProvider {
  const { graphApiVersion, phoneNumberId, accessToken, verifyToken, appSecret } = config.whatsapp.meta;

  const http = axios.create({
    baseURL: `https://graph.facebook.com/${graphApiVersion}`,
    headers: { Authorization: `Bearer ${accessToken}` },
    timeout: 15_000,
  });

  async function sendPayload(payload: Record<string, unknown>): Promise<void> {
    await http.post(`/${phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...payload,
    });
  }

  async function uploadMedia(base64: string, mimetype: string, filename: string): Promise<string> {
    const buffer = Buffer.from(base64, 'base64');
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('file', buffer, { filename, contentType: mimetype });
    const { data } = await http.post<{ id: string }>(`/${phoneNumberId}/media`, form, {
      headers: form.getHeaders(),
    });
    return data.id;
  }

  return {
    name: 'meta',

    async sendText(to, text) {
      await sendPayload({ to, type: 'text', text: { body: text, preview_url: false } });
    },

    async sendMedia(to, media: OutboundMedia) {
      const mediaId = await uploadMedia(media.base64, media.mimetype, media.filename ?? 'arquivo');
      const body: Record<string, unknown> = { id: mediaId };
      if (media.caption && media.type !== 'audio') body.caption = media.caption;
      await sendPayload({ to, type: media.type, [media.type]: body });
    },

    async sendChoice(to, title, options: ChoiceOption[]) {
      await sendPayload({
        to,
        type: 'interactive',
        interactive: {
          type: 'list',
          body: { text: title },
          action: {
            button: 'Ver opções',
            sections: [
              {
                title,
                rows: options.map((o) => ({ id: o.id, title: o.label.slice(0, 24), description: o.description?.slice(0, 72) })),
              },
            ],
          },
        },
      });
    },

    async sendTemplate(to, templateName, languageCode, params) {
      await sendPayload({
        to,
        type: 'template',
        template: {
          name: templateName,
          language: { code: languageCode },
          ...(params && params.length > 0
            ? { components: [{ type: 'body', parameters: params.map((p) => ({ type: 'text', text: p })) }] }
            : {}),
        },
      });
    },

    async markAsRead(message: NormalizedInboundMessage) {
      await http.post(`/${phoneNumberId}/messages`, {
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: message.providerMessageId,
      }).catch(() => undefined);
    },

    async downloadMedia(media: NormalizedMedia): Promise<DownloadedMedia | null> {
      try {
        const mediaId = media.providerRef as string;
        const { data: meta } = await http.get<{ url: string; mime_type: string }>(`/${mediaId}`);
        const response = await axios.get<ArrayBuffer>(meta.url, {
          responseType: 'arraybuffer',
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        return {
          base64: Buffer.from(response.data).toString('base64'),
          mimetype: meta.mime_type,
        };
      } catch (err) {
        console.error('[Meta] downloadMedia erro:', err);
        return null;
      }
    },

    verifyWebhookHandshake(query: Record<string, string | undefined>): string | null {
      const mode = query['hub.mode'];
      const token = query['hub.verify_token'];
      const challenge = query['hub.challenge'];
      if (mode === 'subscribe' && token === verifyToken && challenge) {
        return challenge;
      }
      return null;
    },

    validateWebhookSignature(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean {
      if (!appSecret) return true; // permite rodar sem assinatura em dev, mas recomenda-se sempre configurar em produção
      const signatureHeader = headers['x-hub-signature-256'];
      const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
      if (!signature) return false;

      const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
      const a = Buffer.from(signature);
      const b = Buffer.from(expected);
      if (a.length !== b.length) return false;
      return crypto.timingSafeEqual(a, b);
    },

    parseWebhookPayload(body: unknown): NormalizedInboundMessage[] {
      const payload = body as MetaWebhookPayload;
      const results: NormalizedInboundMessage[] = [];

      for (const entry of payload.entry ?? []) {
        for (const change of entry.changes ?? []) {
          if (change.field !== 'messages') continue;
          const { messages, contacts } = change.value;
          for (const message of messages ?? []) {
            const text = extractText(message);
            const media = extractMedia(message);
            if (!text && !media) continue;

            const pushName = contacts?.find((c) => c.wa_id === message.from)?.profile?.name;

            results.push({
              provider: 'meta',
              providerMessageId: message.id,
              phone: message.from,
              pushName,
              text,
              media,
              timestamp: parseInt(message.timestamp, 10) * 1000,
            });
          }
        }
      }
      return results;
    },
  };
}
