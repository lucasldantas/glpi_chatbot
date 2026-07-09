import axios from 'axios';
import { getWhatsAppProvider } from '../providers';
import type { OutboundMedia } from '../providers';
import * as sessionStore from '../session/redis';
import * as chatwoot from '../services/chatwoot.service';
import * as chatwootDb from '../services/chatwoot-db.service';
import * as typebotService from '../services/typebot.service';
import type { BridgeOutboundItem } from '../services/typebot.service';
import type { BridgeSession, NormalizedInboundMessage, TypebotChatResponse } from '../types';
import { config } from '../config';

// Ponte WhatsApp <-> Typebot.
//
// Responsabilidade única: rotear a mensagem normalizada (já convertida pelo
// WhatsAppProvider ativo) para o lugar certo:
//  - se a conversa está em HANDOFF (atendimento humano), faz proxy direto
//    para o Chatwoot, sem passar pelo Typebot (igual ao protótipo);
//  - caso contrário, envia a mensagem para a sessão do Typebot (iniciando uma
//    nova sessão se necessário) e traduz a resposta de volta para WhatsApp.
//
// Toda a lógica de negócio (identificação, chamados) fica nos fluxos
// visuais do Typebot + nos endpoints REST em routes/api.routes.ts — este
// arquivo não conhece nada sobre GLPI.

function buildPrefilledVariables(message: NormalizedInboundMessage): Record<string, string> {
  return {
    phone: message.phone,
    pushName: message.pushName ?? '',
    companyName: config.bot.companyName,
    botName: config.bot.botName,
    supportTeam: config.bot.supportTeam,
  };
}

// A cada vez que o fluxo é republicado (builder ou load-typebot-flow.sh), o
// Typebot troca de registro internamente e invalida sessões de conversa que
// já estavam em andamento contra a versão anterior — continueChat passa a
// devolver 404 "Session not found" pra quem tinha uma conversa aberta na hora
// da republicação. Em vez de propagar isso como erro genérico pro usuário,
// detecta esse caso específico e inicia uma sessão nova transparentemente.
function isSessionNotFoundError(err: unknown): boolean {
  return axios.isAxiosError(err) && err.response?.status === 404;
}

async function urlToBase64(url: string): Promise<{ base64: string; mimetype: string } | null> {
  try {
    const response = await axios.get<ArrayBuffer>(url, { responseType: 'arraybuffer', timeout: 15_000 });
    const mimetype = (response.headers['content-type'] as string) || 'application/octet-stream';
    return { base64: Buffer.from(response.data).toString('base64'), mimetype };
  } catch (err) {
    console.error('[Bridge] falha ao baixar mídia do Typebot:', url, err);
    return null;
  }
}

async function deliverOutboundItems(phone: string, items: BridgeOutboundItem[]): Promise<void> {
  const provider = getWhatsAppProvider();

  for (const item of items) {
    if (item.kind === 'text' && item.text) {
      await provider.sendText(phone, item.text);
      continue;
    }

    if ((item.kind === 'image' || item.kind === 'video' || item.kind === 'audio') && item.url) {
      const downloaded = await urlToBase64(item.url);
      if (!downloaded) continue;
      const media: OutboundMedia = {
        type: item.kind,
        base64: downloaded.base64,
        mimetype: downloaded.mimetype,
        filename: `${item.kind}.${downloaded.mimetype.split('/')[1] ?? 'bin'}`,
      };
      await provider.sendMedia(phone, media);
      continue;
    }

    if (item.kind === 'choice' && item.options) {
      await provider.sendChoice(phone, item.choiceTitle ?? 'Escolha uma opção', item.options);
    }
  }
}

// Gateways WhatsApp reentregam webhooks que falharam (ex: backend fora do ar
// no momento) — a Evolution API chega a tentar até 10 vezes. Se essa
// reentrega só for bem-sucedida muito tempo depois, a mensagem original já
// não é mais relevante (a sessão pode já estar noutra conversa/estado).
// Descarta silenciosamente qualquer mensagem "velha demais" em vez de
// processá-la como se fosse nova agora.
const MAX_MESSAGE_AGE_MS = 5 * 60 * 1000;

// Limite de anexos retidos por sessão enquanto o usuário ainda não abriu o
// chamado (ver captura de mídia em handleInboundMessage).
const MAX_PENDING_ATTACHMENTS = 5;

export async function handleInboundMessage(message: NormalizedInboundMessage): Promise<void> {
  const provider = getWhatsAppProvider();

  if (Date.now() - message.timestamp > MAX_MESSAGE_AGE_MS) {
    console.warn(`[Bridge] mensagem de ${message.phone} descartada por ser antiga demais (reentrega tardia do gateway?)`);
    return;
  }

  const isNew = await sessionStore.markMessageProcessed(message.providerMessageId);
  if (!isNew) return;

  void provider.markAsRead(message).catch(() => undefined);

  let session = await sessionStore.getSession(message.phone);

  // ─── CSAT: pergunta feita direto pela ponte, bypassando o Typebot ───────────
  // (a API pública do Typebot não permite retomar uma sessão num grupo
  // específico — ver comentário em resumeAtCsat)
  if (session?.mode === 'CSAT') {
    if (message.text) {
      await handleCsatReply(message.phone, message.text, session);
    }
    return;
  }

  // ─── Handoff humano: proxy direto para o Chatwoot, sem passar pelo Typebot ──
  if (session?.mode === 'HANDOFF') {
    const conversationId = session.chatwootConversationId;
    if (!conversationId) return;

    if (message.text) {
      await chatwoot.sendIncomingMessage(conversationId, message.text).catch(console.error);
    }
    if (message.media) {
      const downloaded = await provider.downloadMedia(message.media);
      if (downloaded) {
        await chatwoot
          .sendIncomingMessageWithFile(conversationId, downloaded.base64, downloaded.mimetype, message.media.filename, message.media.caption)
          .catch(console.error);
      }
    }
    return;
  }

  if (!session) {
    session = sessionStore.createSession(message.phone, message.provider);
    await sessionStore.saveSession(message.phone, session);
  }

  // Typebot não recebe arquivos do WhatsApp diretamente (só texto) — mídia
  // enviada durante o fluxo do bot fica retida aqui até um chamado GLPI
  // existir para ser vinculada (ver routes/api.routes.ts, POST /tickets).
  // Capado em MAX_PENDING_ATTACHMENTS pra não crescer sem limite se o
  // usuário nunca chegar a abrir um chamado.
  if (message.media) {
    const downloaded = await provider.downloadMedia(message.media);
    if (downloaded) {
      const attachments = session.pendingAttachments ?? [];
      attachments.push({
        base64: downloaded.base64,
        mimetype: downloaded.mimetype,
        filename: message.media.filename,
      });
      session.pendingAttachments = attachments.slice(-MAX_PENDING_ATTACHMENTS);
      await sessionStore.saveSession(message.phone, session);
      await provider.sendText(
        message.phone,
        '📎 Anexo recebido! Pode enviar outro, ou digite *CONTINUAR* se já enviou tudo.',
      ).catch(() => undefined);
    }
  }

  // Mídia sem texto: já foi tratada acima (se aplicável) — sem bloco no
  // Typebot pra receber arquivo, não há o que mais fazer com a mensagem.
  if (!message.text) return;

  try {
    let response: TypebotChatResponse;
    if (session.typebotSessionId) {
      try {
        response = await typebotService.continueChat(session.typebotSessionId, message.text);
      } catch (err) {
        if (!isSessionNotFoundError(err)) throw err;
        console.warn(`[Bridge] sessão Typebot de ${message.phone} não existe mais (fluxo republicado?) — iniciando nova sessão`);
        response = await typebotService.startChat({ prefilledVariables: buildPrefilledVariables(message) });
      }
    } else {
      response = await typebotService.startChat({ prefilledVariables: buildPrefilledVariables(message) });
    }

    // Enquanto o continueChat estava rodando, o próprio Typebot pode ter
    // chamado de volta nossos endpoints (ex: POST /api/handoff), que leem e
    // gravam a sessão de forma independente (ex: mode -> HANDOFF). Se a gente
    // simplesmente regravasse a cópia de `session` que carregamos no início
    // desta função, apagaríamos essa atualização concorrente. Por isso,
    // busca a versão mais recente da sessão agora e só aplica por cima o que
    // esta função realmente é responsável por manter: o typebotSessionId.
    const latestSession = (await sessionStore.getSession(message.phone)) ?? session;
    if (response.sessionId) {
      latestSession.typebotSessionId = response.sessionId;
    }
    await sessionStore.saveSession(message.phone, latestSession);

    const items = typebotService.mapMessagesToOutbound(response.messages, response.input);
    await deliverOutboundItems(message.phone, items);
  } catch (err) {
    console.error(`[Bridge] erro ao processar mensagem de ${message.phone}:`, err);
    await provider.sendText(message.phone, '❌ Ocorreu um erro inesperado. Por favor, tente novamente.').catch(() => undefined);
  }
}

// Chamado pelo webhook do Chatwoot quando o analista resolve a conversa.
// Sai do modo HANDOFF e faz a pergunta de CSAT diretamente pela ponte.
//
// Ideal seria retomar o fluxo visual do Typebot no grupo de CSAT, mas a API
// pública do Typebot (POST /v1/typebots/{publicId}/startChat) não aceita
// iniciar uma sessão a partir de um grupo específico — "startGroupId" só
// existe internamente, usado pelo bloco lógico "Jump" dentro de uma sessão já
// em andamento, não pela API HTTP de start. Por isso essa última etapa fica
// hardcoded na ponte, igual o protótipo original fazia.
export async function resumeAtCsat(phone: string): Promise<void> {
  const session = await sessionStore.getSession(phone);
  if (!session) return;

  if (!config.csat.enabled) {
    // Atendimento já terminou aqui (handoff resolvido) — apaga a sessão em vez
    // de só voltar pro modo BOT, senão o typebotSessionId antigo fica retido e
    // o idle-sweep interpreta como "parado no meio do fluxo" (ver
    // handleCsatReply, mesmo motivo).
    await sessionStore.deleteSession(phone);
    return;
  }

  session.mode = 'CSAT';
  await sessionStore.saveSession(phone, session);

  const provider = getWhatsAppProvider();
  await provider.sendText(
    phone,
    '⭐ *Pesquisa de satisfação*\n\nDe *1 a 10*, como você avalia o atendimento que recebeu?\n\n_(Digite apenas o número)_',
  ).catch(() => undefined);
}

async function handleCsatReply(phone: string, text: string, session: BridgeSession): Promise<void> {
  const provider = getWhatsAppProvider();
  const score = parseInt(text.trim(), 10);

  if (Number.isNaN(score) || score < 1 || score > 10) {
    await provider.sendText(phone, 'Por favor, envie apenas um número de *1 a 10*.').catch(() => undefined);
    return;
  }

  const emoji = score >= 9 ? '😄' : score >= 7 ? '🙂' : score >= 5 ? '😐' : '😕';
  await provider.sendText(
    phone,
    `${emoji} Obrigado pela avaliação! Você deu nota *${score}/10*.\n\nSua opinião é muito importante para continuarmos melhorando. Até a próxima! 👋`,
  ).catch(() => undefined);

  const conversationId = session.chatwootConversationId;
  if (conversationId) {
    const messageId = await chatwoot
      .sendBotMessage(conversationId, '⭐ Avaliação CSAT respondida — coletado via WhatsApp', true)
      .catch((err) => { console.error('[CSAT] erro nota privada:', err); return null; });

    if (messageId) {
      const contactId = session.chatwootContactId ?? await chatwoot.getConversationContactId(conversationId).catch(() => null);
      if (contactId) {
        const assignedAgentId = await chatwoot.getConversationAssigneeId(conversationId).catch(() => null);
        await chatwootDb.submitCsatToReport({ conversationId, messageId, contactId, score, assignedAgentId }).catch(console.error);
      }
    }
  }

  // Atendimento terminou aqui — apaga a sessão em vez de só voltar pro modo
  // BOT: se o typebotSessionId antigo ficasse retido, o idle-sweep
  // interpretaria essa conversa encerrada como "parada no meio do fluxo" e
  // dispararia os avisos de inatividade sem motivo (ver session/idle-sweep.ts).
  // Próxima mensagem do usuário começa 100% do zero, como esperado.
  await sessionStore.deleteSession(phone);
}
