import { Pool } from 'pg';
import { config } from '../config';

// Reaproveitado 100% do protótipo — insere a nota CSAT diretamente na tabela
// do Chatwoot para que apareça no relatório nativo de satisfação.

function toChatwootRating(score: number): number {
  if (score <= 2) return 1;
  if (score <= 4) return 2;
  if (score <= 6) return 3;
  if (score <= 8) return 4;
  return 5;
}

let pool: Pool | null = null;

function getPool(): Pool | null {
  const host = process.env.CHATWOOT_DB_HOST;
  const user = process.env.CHATWOOT_DB_USER;
  const password = process.env.CHATWOOT_DB_PASSWORD;
  const database = process.env.CHATWOOT_DB_NAME;

  if (!host || !user || !password || !database) return null;

  if (!pool) {
    pool = new Pool({
      host, user, password, database,
      max: 2,
      connectionTimeoutMillis: 4_000,
      idleTimeoutMillis: 30_000,
    });
    pool.on('error', (err) => {
      console.error('[ChatwootDB] pool error:', err.message);
      pool = null;
    });
  }
  return pool;
}

export async function submitCsatToReport(params: {
  conversationId: number;
  messageId: number;
  contactId: number;
  score: number;
  assignedAgentId?: number | null;
}): Promise<void> {
  const db = getPool();
  if (!db) {
    console.warn('[CSAT] variáveis CHATWOOT_DB_* não configuradas — pulando relatório');
    return;
  }

  const { conversationId, messageId, contactId, score, assignedAgentId } = params;
  const rating = toChatwootRating(score);
  const feedback = `Nota WhatsApp: ${score}/10`;

  // assigned_agent_id precisa vir preenchido para a linha aparecer na lista
  // detalhada do relatório de CSAT no Chatwoot (o resumo agregado no topo
  // aparece mesmo sem isso, só a lista de baixo que exige). Só vem preenchido
  // se a conversa já tiver sido atribuída a um agente antes da resolução.
  await db.query(
    `INSERT INTO csat_survey_responses
       (account_id, conversation_id, message_id, rating, feedback_message, contact_id, assigned_agent_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
     ON CONFLICT (message_id) DO NOTHING`,
    [config.chatwoot.accountId, conversationId, messageId, rating, feedback, contactId, assignedAgentId ?? null],
  );

  console.log(`[CSAT] nota ${score}/10 (rating=${rating}) registrada no relatório Chatwoot (conv ${conversationId})`);
}
