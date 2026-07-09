import Redis from 'ioredis';
import { config } from '../config';
import type { BridgeSession } from '../types';

export const redis = new Redis(config.redis.url, { lazyConnect: true });

redis.on('error', (err) => console.error('[Redis] erro:', err.message));

export async function connect(): Promise<void> {
  await redis.connect();
  console.log('[Redis] conectado');
}

function sessionKey(phone: string): string {
  return `wa:session:${phone}`;
}

export async function getSession(phone: string): Promise<BridgeSession | null> {
  const raw = await redis.get(sessionKey(phone));
  if (!raw) return null;
  return JSON.parse(raw) as BridgeSession;
}

export async function saveSession(phone: string, session: BridgeSession): Promise<void> {
  session.lastActivityAt = Date.now();
  await redis.setex(sessionKey(phone), config.redis.sessionTtlSeconds, JSON.stringify(session));
  // Toda gravação normal representa atividade real do usuário — reinicia a
  // progressão de avisos de inatividade (ver session/idle-sweep.ts).
  await redis.del(idleStageKey(phone));
}

export async function deleteSession(phone: string): Promise<void> {
  await redis.del(sessionKey(phone));
  await redis.del(idleStageKey(phone));
}

// ─── Avisos de inatividade (idle-sweep.ts) ─────────────────────────────────
//
// O estágio fica numa chave própria, fora de BridgeSession, porque
// saveSession sempre reseta lastActivityAt — se o estágio vivesse dentro da
// sessão, marcá-lo via saveSession adiantaria a atividade e o usuário nunca
// chegaria ao próximo aviso/encerramento.

function idleStageKey(phone: string): string {
  return `idle:${phone}`;
}

export async function getIdleStage(phone: string): Promise<number> {
  const raw = await redis.get(idleStageKey(phone));
  return raw ? Number(raw) : 0;
}

export async function setIdleStage(phone: string, stage: number): Promise<void> {
  await redis.setex(idleStageKey(phone), config.redis.sessionTtlSeconds, String(stage));
}

// Varre as sessões de ponte ativas (usado pelo sweep de inatividade).
export async function listSessionPhones(): Promise<string[]> {
  const prefix = sessionKey('');
  const phones: string[] = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 100);
    cursor = next;
    phones.push(...keys.map((key) => key.slice(prefix.length)));
  } while (cursor !== '0');
  return phones;
}

export function createSession(
  phone: string,
  provider: 'evolution' | 'meta',
): BridgeSession {
  return {
    phone,
    provider,
    mode: 'BOT',
    lastActivityAt: Date.now(),
  };
}

// Retorna true se a mensagem é nova (primeira vez), false se duplicada.
// Mesma lógica de deduplicação do protótipo — necessária pois tanto a
// Evolution API quanto a Meta Cloud API podem reentregar o mesmo webhook.
export async function markMessageProcessed(providerMessageId: string): Promise<boolean> {
  const result = await redis.set(`dedup:${providerMessageId}`, '1', 'EX', 60, 'NX');
  return result === 'OK';
}

// Mapeia conversationId do Chatwoot -> phone, para resolver o handoff quando
// o Chatwoot dispara conversation_status_changed (resolved).
export async function saveConversationPhone(conversationId: number, phone: string): Promise<void> {
  await redis.setex(`conv:${conversationId}`, 60 * 60 * 24, phone); // TTL 24h
}

export async function getPhoneByConversation(conversationId: number): Promise<string | null> {
  return redis.get(`conv:${conversationId}`);
}

// Guarda a ordem numerada de chamados exibida em "Consultar Meus Chamados",
// para resolver a escolha do usuário (ex: "2") sem exigir que o Typebot
// mantenha um array de IDs em variável — essa memória de curto prazo fica
// aqui no backend, assim como o resto da sessão da ponte.
export async function saveTicketList(phone: string, ticketIds: number[]): Promise<void> {
  await redis.setex(`ticketlist:${phone}`, 600, JSON.stringify(ticketIds));
}

export async function getTicketList(phone: string): Promise<number[] | null> {
  const raw = await redis.get(`ticketlist:${phone}`);
  if (!raw) return null;
  return JSON.parse(raw) as number[];
}
