import { Router } from 'express';
import type { Request } from 'express';
import { getWhatsAppProvider } from '../providers';
import * as bridge from '../bridge/typebot-bridge';
import { handleChatwootWebhook } from '../webhooks/chatwoot.webhook';

// Um único endpoint de webhook para WhatsApp, independente do provedor —
// tanto a Evolution API quanto a Meta Cloud API são configuradas para apontar
// para esta mesma URL. Qual provedor efetivamente processa o payload é
// decidido em runtime por WHATSAPP_PROVIDER (ver providers/index.ts), então
// trocar de ambiente é só apontar o webhook do gateway ativo para cá.

interface RequestWithRawBody extends Request {
  rawBody?: Buffer;
}

export const webhooksRouter = Router();

// Handshake de verificação (só a Meta Cloud API usa; a Evolution não chama este método)
webhooksRouter.get('/whatsapp', (req, res) => {
  const provider = getWhatsAppProvider();
  const challenge = provider.verifyWebhookHandshake(req.query as Record<string, string | undefined>);
  if (challenge !== null) {
    res.status(200).send(challenge);
    return;
  }
  res.sendStatus(403);
});

webhooksRouter.post('/whatsapp', async (req: RequestWithRawBody, res) => {
  res.sendStatus(200); // responde imediatamente para não estourar timeout do gateway

  const provider = getWhatsAppProvider();

  const signatureOk = provider.validateWebhookSignature(req.rawBody ?? Buffer.from(JSON.stringify(req.body)), req.headers);
  if (!signatureOk) {
    console.warn('[Webhook] assinatura inválida — payload descartado');
    return;
  }

  const messages = provider.parseWebhookPayload(req.body);
  for (const message of messages) {
    await bridge.handleInboundMessage(message).catch((err) => {
      console.error('[Webhook] erro ao processar mensagem:', err);
    });
  }
});

webhooksRouter.post('/chatwoot', handleChatwootWebhook);
