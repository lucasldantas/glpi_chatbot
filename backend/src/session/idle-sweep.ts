import { config } from '../config';
import { getWhatsAppProvider } from '../providers';
import * as sessionStore from './redis';

// Varre periodicamente as sessões da ponte em modo BOT e, se o usuário
// parou de responder no meio do fluxo do Typebot, envia avisos progressivos
// até encerrar a sessão (a próxima mensagem começa do zero). Não se aplica a
// HANDOFF (humano já assumiu) nem CSAT (pergunta única, tratada aparte).

const NUDGE_1_MESSAGE = 'Você ainda está aí? Fico no aguardo da sua resposta 🙂';
const NUDGE_2_MESSAGE = 'Ainda estou por aqui, pode falar! 🙂';
const CLOSE_MESSAGE = 'Como não tive retorno, vou encerrar esse atendimento por aqui. Quando quiser, é só me mandar uma mensagem que a gente começa do zero! 👋';

async function sweepOnce(): Promise<void> {
  const provider = getWhatsAppProvider();
  const phones = await sessionStore.listSessionPhones();

  for (const phone of phones) {
    const session = await sessionStore.getSession(phone);
    if (!session || session.mode !== 'BOT' || !session.typebotSessionId) continue;

    const idleMinutes = (Date.now() - session.lastActivityAt) / 60_000;

    if (idleMinutes >= config.idle.closeMinutes) {
      await provider.sendText(phone, CLOSE_MESSAGE).catch(() => undefined);
      await sessionStore.deleteSession(phone);
      continue;
    }

    const stage = await sessionStore.getIdleStage(phone);

    if (idleMinutes >= config.idle.nudge2Minutes && stage < 2) {
      await provider.sendText(phone, NUDGE_2_MESSAGE).catch(() => undefined);
      await sessionStore.setIdleStage(phone, 2);
    } else if (idleMinutes >= config.idle.nudge1Minutes && stage < 1) {
      await provider.sendText(phone, NUDGE_1_MESSAGE).catch(() => undefined);
      await sessionStore.setIdleStage(phone, 1);
    }
  }
}

export function startIdleSweep(): void {
  if (!config.idle.enabled) {
    console.log('[IdleSweep] desativado (IDLE_NUDGE_ENABLED=false)');
    return;
  }

  setInterval(() => {
    sweepOnce().catch((err) => console.error('[IdleSweep] erro na varredura:', err));
  }, config.idle.sweepIntervalSeconds * 1000);

  console.log(
    `[IdleSweep] ativo — nudge1=${config.idle.nudge1Minutes}min nudge2=${config.idle.nudge2Minutes}min encerramento=${config.idle.closeMinutes}min (varredura a cada ${config.idle.sweepIntervalSeconds}s)`,
  );
}
