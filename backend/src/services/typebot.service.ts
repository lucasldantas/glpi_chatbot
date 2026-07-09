import axios from 'axios';
import { config } from '../config';
import type { ChoiceOption } from '../providers';
import type { TypebotChatResponse, TypebotMessage, TypebotRichTextElement } from '../types';

// Cliente da Chat API do Typebot self-hosted (engine do Viewer). O Typebot
// open-source não tem canal nativo de WhatsApp — por isso o backend age como
// "ponte": recebe a mensagem do usuário via WhatsAppProvider, repassa para
// esta API, e traduz a resposta do Typebot de volta para WhatsApp.
//
// Referência: https://docs.typebot.io (Chat API / "Bot" API do Viewer).
// Os endpoints e o formato de resposta podem mudar entre versões do Typebot —
// confirme contra a versão instalada antes de ir para produção (ver
// docs/ARCHITECTURE.md, seção "Checklist de migração").

const http = axios.create({
  baseURL: config.typebot.viewerUrl,
  timeout: config.typebot.apiTimeoutMs,
  headers: { 'Content-Type': 'application/json' },
});

export interface BridgeOutboundItem {
  kind: 'text' | 'image' | 'video' | 'audio' | 'choice';
  text?: string;
  url?: string;
  choiceTitle?: string;
  options?: ChoiceOption[];
}

function flattenLeaf(node: TypebotRichTextElement): string {
  let text = node.text ?? (node.children ? node.children.map(flattenLeaf).join('') : '');
  if (node.bold) text = `*${text}*`;
  if (node.italic) text = `_${text}_`;
  return text;
}

function flattenNode(node: TypebotRichTextElement): string {
  if (node.children) {
    const inner = node.children.map(flattenLeaf).join('');
    if (node.type === 'a' && node.url) return inner ? `${inner} (${node.url})` : node.url;
    return inner;
  }
  return flattenLeaf(node);
}

// Conversão best-effort do rich text (Slate.js) do Typebot para o markdown
// simples suportado pelo WhatsApp (*negrito*, _itálico_). Listas numeradas e
// formatação mais elaborada devem ser escritas como texto simples dentro do
// bloco do Typebot para um resultado previsível no WhatsApp.
function flattenRichText(elements?: TypebotRichTextElement[]): string {
  if (!elements || elements.length === 0) return '';
  return elements.map(flattenNode).join('\n').trim();
}

export function mapMessagesToOutbound(
  messages: TypebotMessage[],
  input: TypebotChatResponse['input'],
): BridgeOutboundItem[] {
  const items: BridgeOutboundItem[] = [];

  for (const message of messages) {
    switch (message.type) {
      case 'text': {
        const text = flattenRichText(message.content?.richText);
        if (text) items.push({ kind: 'text', text });
        break;
      }
      case 'image':
      case 'video':
      case 'audio': {
        if (message.content?.url) items.push({ kind: message.type, url: message.content.url });
        break;
      }
      default:
        // Outros tipos (embed, etc.) não têm equivalente direto em WhatsApp —
        // ignorados silenciosamente. Evite usá-los nos fluxos de WhatsApp.
        break;
    }
  }

  if (input?.type === 'choice input' && input.items?.length) {
    items.push({
      kind: 'choice',
      choiceTitle: input.options?.buttonLabel || 'Escolha uma opção',
      options: input.items.map((i) => ({ id: i.id, label: i.content })),
    });
  }

  return items;
}

export async function startChat(params: {
  prefilledVariables?: Record<string, string | number | boolean>;
}): Promise<TypebotChatResponse> {
  const { data } = await http.post<TypebotChatResponse>(
    `/api/v1/typebots/${config.typebot.mainTypebotId}/startChat`,
    { prefilledVariables: params.prefilledVariables },
  );
  return data;
}

export async function continueChat(
  sessionId: string,
  message: string,
): Promise<TypebotChatResponse> {
  const { data } = await http.post<TypebotChatResponse>(
    `/api/v1/sessions/${sessionId}/continueChat`,
    { message },
  );
  return data;
}
