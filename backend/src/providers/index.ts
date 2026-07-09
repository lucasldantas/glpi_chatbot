import { config } from '../config';
import { createEvolutionProvider } from './evolution.provider';
import { createMetaProvider } from './meta.provider';
import type { WhatsAppProvider } from './types';

export type { WhatsAppProvider, OutboundMedia, ChoiceOption } from './types';

let instance: WhatsAppProvider | null = null;

// Ponto único de troca de provedor: WHATSAPP_PROVIDER=evolution|meta no .env.
// Nenhum outro arquivo decide qual provedor usar — todos recebem a instância
// já resolvida a partir daqui.
export function getWhatsAppProvider(): WhatsAppProvider {
  if (instance) return instance;

  if (config.whatsapp.provider === 'meta') {
    instance = createMetaProvider();
  } else {
    instance = createEvolutionProvider();
  }

  console.log(`[WhatsApp] provedor ativo: ${instance.name}`);
  return instance;
}
