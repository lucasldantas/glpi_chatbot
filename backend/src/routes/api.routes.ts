import { Router } from 'express';
import { config } from '../config';
import * as glpi from '../services/glpi.service';
import * as chatwoot from '../services/chatwoot.service';
import * as chatwootDb from '../services/chatwoot-db.service';
import * as sessionStore from '../session/redis';
import { TICKET_STATUS_LABEL } from '../types';

// Contrato de API entre o Typebot e o backend de integração.
//
// Cada rota aqui corresponde a um bloco "HTTP Request" no builder do Typebot.
// Ver docs/ARCHITECTURE.md, seção "Como montar os fluxos no Typebot", para o passo a
// passo de qual bloco usar e quais variáveis capturar de cada resposta.

export const apiRouter = Router();

// ─── Identificação (GLPI) ─────────────────────────────────────────────────────
// POST /api/auth/identify  { email }
// -> { found, glpiUserId, firstName, fullName }
apiRouter.post('/auth/identify', async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'email inválido' });
    return;
  }

  try {
    const user = await glpi.findUserByEmail(email);
    if (!user) {
      res.json({ found: 'false' });
      return;
    }

    const fullName = [user.firstname, user.realname].filter(Boolean).join(' ').trim() || user.name;
    res.json({
      found: 'true',
      glpiUserId: user.id,
      firstName: fullName.split(' ')[0],
      fullName,
      email,
    });
  } catch (err) {
    console.error('[API] erro em /auth/identify:', err);
    res.status(502).json({ error: 'falha ao consultar GLPI' });
  }
});

// ─── Abertura de chamado (GLPI) ────────────────────────────────────────────────
// POST /api/tickets  { title, description, glpiUserId?, requesterName?, requesterEmail?, categoryId?, phone? }
// -> { ticketId, ticketUrl }
//
// `categoryId` vem do próprio fluxo do Typebot (bloco "Set variable" no
// início do grupo "Identificação", editável direto no builder) — a mesma
// categoria vale para chamado normal e onboarding, o backend só repassa.
//
// `phone` é opcional (onboarding não manda) — quando presente, usado só pra
// buscar anexos que o usuário enviou durante o fluxo (ver typebot-bridge.ts,
// captura de mídia em handleInboundMessage) e vinculá-los ao chamado recém-
// criado. Uma falha ao anexar não derruba a abertura do chamado.
apiRouter.post('/tickets', async (req, res) => {
  const { title, description, glpiUserId, requesterName, requesterEmail, categoryId, phone } = req.body ?? {};
  if (!title || !description) {
    res.status(400).json({ error: 'title e description são obrigatórios' });
    return;
  }

  try {
    const ticket = await glpi.createTicket({
      title: String(title),
      description: String(description),
      glpiUserId: glpiUserId ? Number(glpiUserId) : undefined,
      requesterName,
      requesterEmail,
      categoryId: categoryId ? Number(categoryId) : undefined,
    });

    if (phone) {
      const session = await sessionStore.getSession(String(phone));
      const attachments = session?.pendingAttachments ?? [];
      for (const attachment of attachments) {
        await glpi
          .attachDocumentToTicket(ticket.id, attachment.base64, attachment.mimetype, attachment.filename)
          .catch((err) => console.error('[API] falha ao anexar arquivo ao chamado', ticket.id, ':', err));
      }
      if (session && attachments.length > 0) {
        session.pendingAttachments = [];
        await sessionStore.saveSession(String(phone), session);
      }
    }

    res.json({ ticketId: ticket.id, ticketUrl: glpi.ticketUrl(ticket.id) });
  } catch (err) {
    console.error('[API] erro em POST /tickets:', err);
    res.status(502).json({ error: 'falha ao abrir chamado no GLPI' });
  }
});

// Pendentes: Novo (1) + Pendente (4) · Em atendimento: 2 + 3 · Concluídos: 5 + 6
const STATUS_GROUPS: { label: string; icon: string; statuses: number[] }[] = [
  { label: 'Pendentes', icon: '⏳', statuses: [1, 4] },
  { label: 'Em atendimento', icon: '🔧', statuses: [2, 3] },
  { label: 'Concluídos', icon: '✅', statuses: [5, 6] },
];

// ─── Consulta de chamados (GLPI) ───────────────────────────────────────────────
// GET /api/tickets?glpiUserId=123&phone=5511999990000
// -> { count, summary, tickets: [{ id, name, status, statusLabel, date }] }
//
// `summary` já vem formatado (texto pronto para um único Text bubble no
// Typebot) e a ordem numerada exibida é guardada no Redis por `phone`, para
// a próxima mensagem do usuário (ex: "2") ser resolvida via POST /tickets/select
// sem o Typebot precisar manter um array de IDs em variável.
apiRouter.get('/tickets', async (req, res) => {
  const glpiUserId = Number(req.query.glpiUserId);
  const phone = String(req.query.phone ?? '');
  if (!glpiUserId || !phone) {
    res.status(400).json({ error: 'glpiUserId e phone são obrigatórios' });
    return;
  }

  try {
    const tickets = await glpi.getTicketsByUser(glpiUserId);

    if (tickets.length === 0) {
      res.json({ count: 0, summary: '✅ Você não possui chamados registrados no momento!', tickets: [] });
      return;
    }

    const orderedIds: number[] = [];
    const lines: string[] = [`📋 *Seus chamados (${tickets.length} no total):*`];

    for (const group of STATUS_GROUPS) {
      const grouped = tickets.filter((t) => group.statuses.includes(t.status));
      if (grouped.length === 0) continue;

      lines.push('', `${group.icon} *${group.label}* (${grouped.length})`);
      for (const t of grouped) {
        orderedIds.push(t.id);
        const date = t.date_creation ? new Date(t.date_creation).toLocaleDateString('pt-BR') : '';
        lines.push(`  *${orderedIds.length}.* [#${t.id}] ${t.name}  📅 ${date}`);
      }
    }

    lines.push('', 'Digite o *número* do chamado para ver detalhes, ou *0* para voltar ao menu:');

    await sessionStore.saveTicketList(phone, orderedIds);

    res.json({
      count: tickets.length,
      summary: lines.join('\n'),
      tickets: tickets.map((t) => ({
        id: t.id,
        name: t.name,
        status: t.status,
        statusLabel: TICKET_STATUS_LABEL[t.status] ?? 'Desconhecido',
        date: t.date_creation,
      })),
    });
  } catch (err) {
    console.error('[API] erro em GET /tickets:', err);
    res.status(502).json({ error: 'falha ao consultar chamados no GLPI' });
  }
});

// POST /api/tickets/select  { phone, choice }
// -> { found: 'true', detail } | { found: 'false' }
//
// Resolve a escolha numérica do usuário (relativa à lista mostrada pelo
// GET /api/tickets mais recente) e devolve o detalhe já formatado.
apiRouter.post('/tickets/select', async (req, res) => {
  const phone = String(req.body?.phone ?? '');
  const choice = parseInt(String(req.body?.choice ?? ''), 10);

  if (!phone || Number.isNaN(choice)) {
    res.status(400).json({ error: 'phone e choice são obrigatórios' });
    return;
  }

  const ticketList = await sessionStore.getTicketList(phone);
  const index = choice - 1;

  if (!ticketList || index < 0 || index >= ticketList.length) {
    res.json({ found: 'false' });
    return;
  }

  try {
    const ticket = await glpi.getTicketById(ticketList[index]);
    if (!ticket) {
      res.json({ found: 'false' });
      return;
    }

    const status = TICKET_STATUS_LABEL[ticket.status] ?? 'Desconhecido';
    const dateCreated = ticket.date_creation ? new Date(ticket.date_creation).toLocaleDateString('pt-BR') : '';
    const dateUpdated = ticket.date_mod ? new Date(ticket.date_mod).toLocaleDateString('pt-BR') : '';
    const cleanContent = ticket.content?.replace(/<[^>]*>/g, '').slice(0, 300) ?? '';

    const detail = [
      `🎫 *Chamado #${ticket.id}*`,
      '',
      `📌 *${ticket.name}*`,
      `📊 Status: *${status}*`,
      `📅 Aberto em: ${dateCreated}`,
      `🔄 Última atualização: ${dateUpdated}`,
      '',
      `📝 *Descrição:*\n${cleanContent}`,
      '',
      `🔗 ${glpi.ticketUrl(ticket.id)}`,
    ].join('\n');

    res.json({ found: 'true', detail });
  } catch (err) {
    console.error('[API] erro em POST /tickets/select:', err);
    res.status(502).json({ error: 'falha ao consultar chamado no GLPI' });
  }
});

// GET /api/tickets/:id
// -> { id, name, status, statusLabel, dateCreation, dateMod, content, url }
apiRouter.get('/tickets/:id', async (req, res) => {
  const ticketId = Number(req.params.id);
  if (!ticketId) {
    res.status(400).json({ error: 'id inválido' });
    return;
  }

  try {
    const ticket = await glpi.getTicketById(ticketId);
    if (!ticket) {
      res.status(404).json({ error: 'chamado não encontrado' });
      return;
    }

    res.json({
      id: ticket.id,
      name: ticket.name,
      status: ticket.status,
      statusLabel: TICKET_STATUS_LABEL[ticket.status] ?? 'Desconhecido',
      dateCreation: ticket.date_creation,
      dateMod: ticket.date_mod,
      content: ticket.content?.replace(/<[^>]*>/g, '').slice(0, 300) ?? '',
      url: glpi.ticketUrl(ticket.id),
    });
  } catch (err) {
    console.error('[API] erro em GET /tickets/:id:', err);
    res.status(502).json({ error: 'falha ao consultar chamado no GLPI' });
  }
});

// ─── Handoff humano (Chatwoot) ─────────────────────────────────────────────────
// POST /api/handoff  { phone, name, email, isAnonymous?, ticketId?, ticketUrl?, subject, description }
// -> { conversationId }
//
// Também marca a sessão da ponte como HANDOFF, para que as próximas mensagens
// do WhatsApp passem a ser encaminhadas direto para o Chatwoot em vez de
// continuarem no fluxo do Typebot (ver bridge/typebot-bridge.ts).
apiRouter.post('/handoff', async (req, res) => {
  const { phone, name, email, isAnonymous, ticketId, ticketUrl, subject, description } = req.body ?? {};
  if (!phone || !name) {
    res.status(400).json({ error: 'phone e name são obrigatórios' });
    return;
  }

  try {
    const contact = await chatwoot.findOrCreateContact(phone, name, isAnonymous ? email : undefined);
    const conversation = await chatwoot.createConversation({
      contactId: contact.id,
      additionalAttributes: ticketId ? { glpi_ticket_id: ticketId, glpi_ticket_url: ticketUrl } : undefined,
    });

    const contextNote = [
      ticketId ? `🎫 *Chamado GLPI #${ticketId}* vinculado a esta conversa` : '🎫 Conversa sem chamado GLPI vinculado',
      ticketUrl ? `🔗 ${ticketUrl}` : undefined,
      `👤 Usuário: ${name}${email ? ` (${email})` : ''}`,
      isAnonymous ? '⚠️ Usuário não cadastrado no GLPI' : '✅ Usuário identificado no GLPI',
      '',
      subject ? `📋 *Assunto:* ${subject}` : undefined,
      description ? `📝 *Descrição:* ${description}` : undefined,
    ].filter(Boolean).join('\n');

    await chatwoot.addNote(conversation.id, contextNote);

    const session = (await sessionStore.getSession(phone)) ?? sessionStore.createSession(phone, config.whatsapp.provider);
    session.mode = 'HANDOFF';
    session.chatwootContactId = contact.id;
    session.chatwootConversationId = conversation.id;
    session.name = name;
    session.email = email;
    session.isAnonymous = Boolean(isAnonymous);
    await sessionStore.saveSession(phone, session);
    await sessionStore.saveConversationPhone(conversation.id, phone);

    res.json({ conversationId: conversation.id });
  } catch (err) {
    console.error('[API] erro em /handoff:', err);
    res.status(502).json({ error: 'falha ao criar conversa no Chatwoot' });
  }
});

// ─── CSAT ──────────────────────────────────────────────────────────────────────
// POST /api/csat  { phone, conversationId, score }
// -> { ok: true }
apiRouter.post('/csat', async (req, res) => {
  const { phone, conversationId, score } = req.body ?? {};
  const numericScore = Number(score);

  if (!phone || !conversationId || Number.isNaN(numericScore) || numericScore < 1 || numericScore > 10) {
    res.status(400).json({ error: 'phone, conversationId e score (1-10) são obrigatórios' });
    return;
  }

  try {
    const messageId = await chatwoot.sendBotMessage(
      Number(conversationId),
      '⭐ Avaliação CSAT respondida — coletado via WhatsApp',
      true,
    ).catch((err) => { console.error('[CSAT] erro nota privada:', err); return null; });

    if (messageId) {
      const session = await sessionStore.getSession(String(phone));
      const contactId = session?.chatwootContactId ?? await chatwoot.getConversationContactId(Number(conversationId)).catch(() => null);

      if (contactId) {
        const assignedAgentId = await chatwoot.getConversationAssigneeId(Number(conversationId)).catch(() => null);
        await chatwootDb.submitCsatToReport({
          conversationId: Number(conversationId),
          messageId,
          contactId,
          score: numericScore,
          assignedAgentId,
        }).catch(console.error);
      }
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[API] erro em /csat:', err);
    res.status(502).json({ error: 'falha ao registrar CSAT' });
  }
});
