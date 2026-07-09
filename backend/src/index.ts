import express from 'express';
import { config } from './config';
import { connect as connectRedis } from './session/redis';
import { startIdleSweep } from './session/idle-sweep';
import { apiRouter } from './routes/api.routes';
import { webhooksRouter } from './routes/webhooks.routes';

const app = express();

// Guarda o corpo cru da requisição — necessário para validar a assinatura
// X-Hub-Signature-256 dos webhooks da Meta Cloud API (HMAC sobre os bytes
// originais, não sobre o JSON re-serializado).
app.use(express.json({
  limit: '10mb',
  verify: (req, _res, buf) => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
  },
}));

// ─── Webhooks (WhatsApp — Evolution ou Meta — e Chatwoot) ───────────────────
app.use('/webhook', webhooksRouter);

// ─── API chamada pelos blocos "HTTP Request" do Typebot ─────────────────────
app.use('/api', apiRouter);

// ─── Health check ─────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', provider: config.whatsapp.provider, ts: new Date().toISOString() });
});

async function bootstrap(): Promise<void> {
  await connectRedis();
  startIdleSweep();

  app.listen(config.port, () => {
    console.log(`[Backend] servidor iniciado na porta ${config.port}`);
    console.log(`[Backend] ambiente: ${config.nodeEnv} | provedor WhatsApp: ${config.whatsapp.provider}`);
  });
}

bootstrap().catch((err) => {
  console.error('[Backend] falha ao iniciar:', err);
  process.exit(1);
});
