import type { DownloadedMedia, NormalizedInboundMessage, NormalizedMedia } from '../types';

// ─── Contrato único de envio/recebimento de WhatsApp ──────────────────────────
//
// Este é o "encaixe" que permite trocar Evolution API <-> Meta Cloud API só
// mudando WHATSAPP_PROVIDER no .env, sem tocar no bridge nem nos fluxos do
// Typebot. Qualquer novo provedor (ex: outro BSP oficial da Meta) só precisa
// implementar esta interface.

export interface OutboundMedia {
  type: 'image' | 'video' | 'document' | 'audio';
  base64: string;
  mimetype: string;
  filename?: string;
  caption?: string;
}

export interface ChoiceOption {
  id: string; // valor que volta como texto quando o usuário escolhe (ex: "1")
  label: string;
  description?: string;
}

export interface WhatsAppProvider {
  readonly name: 'evolution' | 'meta';

  /** Texto simples. */
  sendText(to: string, text: string): Promise<void>;

  /** Imagem, vídeo, documento ou áudio. */
  sendMedia(to: string, media: OutboundMedia): Promise<void>;

  /**
   * Menu de opções (usado quando o bloco do Typebot é "choice input").
   * Evolution -> sendList; Meta -> interactive list message. Ambos suportam
   * até 10 itens, o que cobre os menus do fluxo (identificação, menu principal,
   * consulta de chamados).
   */
  sendChoice(to: string, title: string, options: ChoiceOption[]): Promise<void>;

  /**
   * Mensagem de template pré-aprovado. Necessária na Meta Cloud API para
   * iniciar/retomar conversa fora da janela de 24h (ex: avisar que um analista
   * vai responder, ou reabrir a conversa após CSAT). Na Evolution API não há
   * essa restrição, então a implementação apenas envia texto livre.
   */
  sendTemplate(to: string, templateName: string, languageCode: string, params?: string[]): Promise<void>;

  markAsRead(message: NormalizedInboundMessage): Promise<void>;

  downloadMedia(media: NormalizedMedia): Promise<DownloadedMedia | null>;

  /**
   * Handshake de verificação do webhook. Só a Meta usa (GET com hub.challenge).
   * Retorna o valor a responder no corpo (200 text/plain) ou null se a
   * verificação não se aplica/falhou.
   */
  verifyWebhookHandshake(query: Record<string, string | undefined>): string | null;

  /**
   * Valida a assinatura do webhook. Só a Meta assina (X-Hub-Signature-256 com
   * o App Secret). Evolution não assina — a implementação retorna sempre true
   * e a autenticação fica por conta da apikey configurada na Evolution.
   */
  validateWebhookSignature(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean;

  /** Normaliza o payload cru do webhook (formato varia por provedor). */
  parseWebhookPayload(body: unknown): NormalizedInboundMessage[];
}
