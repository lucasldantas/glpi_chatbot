import json, random, string

def rid(n=24):
    return ''.join(random.choices(string.ascii_lowercase + string.digits, k=n))

groups = []
edges = []
variables = []
items_by_id = {}

def add_var(name, session=False):
    for v in variables:
        if v['name'] == name:
            return v['id']
    vid = rid()
    variables.append({"id": vid, "name": name, "isSessionVariable": session})
    return vid

def text_bubble(text):
    return {"id": rid(), "type": "text", "content": {"richText": [
        {"id": rid(10), "type": "p", "children": [{"text": text}]}
    ]}}

def text_input(var_name, input_mode=None, placeholder=""):
    vid = add_var(var_name)
    opts = {"labels": {"button": "", "placeholder": placeholder}, "variableId": vid}
    if input_mode:
        opts["inputMode"] = input_mode
    return {"id": rid(), "type": "text input", "options": opts}

def number_input(var_name, mn=None, mx=None):
    vid = add_var(var_name)
    opts = {"labels": {"button": "", "placeholder": ""}, "variableId": vid}
    if mn is not None: opts["min"] = mn
    if mx is not None: opts["max"] = mx
    return {"id": rid(), "type": "number input", "options": opts}

def choice_input(items_value_label, button_label="Ver opções"):
    # items_value_label: lista de (value, content_text). "value" é o que precisa
    # bater com o texto puro digitado no WhatsApp (o Typebot casa pelo campo
    # "value" do item quando ele existe — sem isso, cai no "content" inteiro,
    # que nunca bate com uma resposta curta tipo "1").
    items = [{"id": rid(), "content": lbl, "value": val} for val, lbl in items_value_label]
    for it in items:
        items_by_id[it["id"]] = it
    block = {"id": rid(), "type": "choice input", "items": items,
             "options": {"isMultipleChoice": False, "buttonLabel": button_label}}
    return block, [it["id"] for it in items]

def webhook(url, body, response_map, method="POST"):
    # response_map: dict of bodyPath -> variable name
    # method precisa ser explícito — sem ele o Typebot assume POST, o que faz
    # uma chamada destinada a GET (ex: listar chamados) cair na rota POST
    # errada do backend (mesmo caminho "/tickets" tem GET=listar e POST=criar).
    mapping = []
    for body_path, var_name in response_map.items():
        vid = add_var(var_name, session=True)
        mapping.append({"id": rid(), "variableId": vid, "bodyPath": f"data.{body_path}"})
    return {"id": rid(), "type": "Webhook", "options": {
        "webhook": {"url": url, "method": method, "body": body, "headers": [{"id": rid()}]},
        "isCustomBody": True,
        "isExecutedOnClient": False,
        "responseVariableMapping": mapping,
    }}

def condition_block(branches):
    # branches: list of (logical_operator, [(var_name, operator, value)])
    items = []
    for logic_op, comps in branches:
        comparisons = []
        for var_name, op, value in comps:
            vid = add_var(var_name)
            comparisons.append({"id": rid(), "variableId": vid, "comparisonOperator": op, "value": value})
        item = {"id": rid(), "content": {"logicalOperator": logic_op, "comparisons": comparisons}}
        items.append(item)
        items_by_id[item["id"]] = item
    return {"id": rid(), "type": "Condition", "items": items}

def set_variable_block(var_name, expression):
    # Bloco "Set variable" (LogicBlockType.SET_VARIABLE = "Set variable",
    # options.type = "Custom" + expressionToEvaluate) — confirmado contra o
    # schema oficial do Typebot (packages/blocks/logic/src/setVariable).
    # Usado para deixar valores de configuração (ex: categoria do GLPI)
    # visíveis e editáveis direto no builder, em vez de escondidos em env vars.
    vid = add_var(var_name)
    return {"id": rid(), "type": "Set variable", "options": {
        "variableId": vid, "type": "Custom", "expressionToEvaluate": expression,
    }}

def jump_block(target_group_id, target_block_id=None):
    opts = {"groupId": target_group_id}
    if target_block_id:
        opts["blockId"] = target_block_id
    return {"id": rid(), "type": "Jump", "options": opts}

def new_group(title, x, y):
    g = {"id": rid(), "title": title, "blocks": [], "graphCoordinates": {"x": x, "y": y}}
    groups.append(g)
    return g

def edge_block_to_block(from_block, to_group, to_block=None, item_id=None):
    e = {"id": rid(), "from": {"blockId": from_block["id"]}, "to": {"groupId": to_group["id"]}}
    if to_block:
        e["to"]["blockId"] = to_block["id"]
    if item_id:
        e["from"]["itemId"] = item_id
        del e["from"]["blockId"]
        e["from"]["blockId"] = from_block["id"]
    edges.append(e)
    from_block["outgoingEdgeId"] = e["id"]
    return e

def edge_item_to(block_id, item_id, to_group, to_block=None):
    e = {"id": rid(), "from": {"blockId": block_id, "itemId": item_id}, "to": {"groupId": to_group["id"]}}
    if to_block:
        e["to"]["blockId"] = to_block["id"]
    edges.append(e)
    items_by_id[item_id]["outgoingEdgeId"] = e["id"]
    return e

def edge_start_to(event_id, to_group, to_block):
    e = {"id": rid(), "from": {"eventId": event_id}, "to": {"groupId": to_group["id"], "blockId": to_block["id"]}}
    edges.append(e)
    return e

BACKEND = "http://backend:3000"

# Variáveis usadas em texto/webhooks mas nunca "capturadas" por um input,
# webhook ou condição precisam ser registradas explicitamente aqui, senão o
# Typebot não sabe que elas existem e prefilledVariables não tem efeito.
add_var("phone")
add_var("botName")
add_var("supportTeam")
add_var("companyName")

# ─────────────────────────────────────────────────────────────────────────────
# GRUPO 1 — Identificação
# ─────────────────────────────────────────────────────────────────────────────
g_id = new_group("Identificação", 0, 0)
# Categoria única do GLPI usada em todos os chamados (inclusive onboarding) —
# fica aqui, visível e editável direto no builder (sem precisar mexer no .env
# ou reiniciar o backend). Troque o valor abaixo pelo ID da categoria no GLPI
# (Configuração → Categorias de chamado). Use "" para não categorizar.
b0_category = set_variable_block("categoryId", "26")
b1 = text_bubble("👋 Olá! Eu sou o {{botName}}, assistente virtual de {{supportTeam}} da {{companyName}}!\n\nEstou aqui para garantir que a sua tecnologia funcione sem interrupções. Como posso te ajudar hoje?")
b2 = text_bubble("🔐 Para começar, preciso te identificar.\n\nInforme seu *e-mail corporativo*:")
b3 = text_input("email", input_mode="email", placeholder="seuemail@empresa.com")
b4 = webhook(f"{BACKEND}/api/auth/identify", '{ "email": "{{email}}" }',
             {"found": "authFound", "glpiUserId": "glpiUserId", "firstName": "firstName", "fullName": "fullName"})
b5_notfound = text_bubble("❌ E-mail *{{email}}* não encontrado no sistema.")
b6_found = text_bubble("✅ Olá, *{{firstName}}*! Identificado com sucesso.")
cond_found = condition_block([("AND", [("authFound", "Equal to", "true")])])
g_id["blocks"] = [b0_category, b1, b2, b3, b4, cond_found]

# ─────────────────────────────────────────────────────────────────────────────
# GRUPO 2 — Menu
# ─────────────────────────────────────────────────────────────────────────────
g_menu = new_group("Menu", 700, 0)
menu_choice_block, menu_items = choice_input(
    [("1", "1️⃣ Abrir Novo Chamado"), ("2", "2️⃣ Consultar Meus Chamados"),
     ("3", "3️⃣ Onboarding / Primeiro Acesso"), ("0", "0️⃣ Sair")],
    button_label="Menu Principal",
)
b_bye = text_bubble("👋 Até logo! Se precisar de ajuda, é só chamar.")
g_menu["blocks"] = [b6_found_ref := text_bubble("📋 Menu Principal\n\nEscolha uma opção abaixo:"), menu_choice_block, b_bye]

# ─────────────────────────────────────────────────────────────────────────────
# GRUPO 3 — Novo Chamado
# ─────────────────────────────────────────────────────────────────────────────
g_ticket = new_group("Novo Chamado", 1400, -300)
nt1 = text_bubble("📝 Vamos abrir um chamado!\n\nInforme um *título resumido* para o seu problema:")
nt2 = text_input("ticketTitle", placeholder="Ex: Impressora não funciona")
nt3 = text_bubble("📄 Agora descreva o problema com mais detalhes (o que acontece, desde quando, mensagens de erro, etc.):")
nt4 = text_input("ticketDescription", placeholder="Descreva com detalhes...")
# Anexo é opcional e capturado pelo backend fora do Typebot (que não recebe
# mídia do WhatsApp) — este passo só existe pra dar a oportunidade e avançar
# o fluxo; ver typebot-bridge.ts (captura de mídia como pendingAttachments).
nt5 = text_bubble("📎 Se quiser, envie agora uma *foto ou arquivo* relacionado ao problema (pode enviar mais de um).\n\nQuando terminar — ou se não tiver nada para anexar — digite *CONTINUAR* para abrir o chamado:")
nt6 = text_input("attachmentAck", placeholder="Digite CONTINUAR para prosseguir")
nt8 = webhook(f"{BACKEND}/api/tickets",
              '{ "title": "{{ticketTitle}}", "description": "{{ticketDescription}}", "glpiUserId": {{glpiUserId}}, "categoryId": {{categoryId}}, "phone": "{{phone}}" }',
              {"ticketId": "ticketId", "ticketUrl": "ticketUrl"})
nt9 = text_bubble("✅ *Chamado #{{ticketId}} aberto com sucesso!*\n\n📌 {{ticketTitle}}\n\n🔗 Acompanhe: {{ticketUrl}}")
nt10 = webhook(f"{BACKEND}/api/handoff",
               '{ "phone": "{{phone}}", "name": "{{fullName}}", "email": "{{email}}", "isAnonymous": false, "ticketId": {{ticketId}}, "ticketUrl": "{{ticketUrl}}", "subject": "{{ticketTitle}}", "description": "{{ticketDescription}}" }',
               {"conversationId": "conversationId"})
nt11 = text_bubble("🤝 Tudo certo! Você foi transferido para um de nossos analistas.\n\nPode continuar enviando mensagens e detalhes sobre o seu caso por aqui. Logo, logo um analista do nosso time de TI vai assumir o seu atendimento! 🚀")
g_ticket["blocks"] = [nt1, nt2, nt3, nt4, nt5, nt6]

g_ticket_open = new_group("Novo Chamado - Abrir", 2100, -300)
g_ticket_open["blocks"] = [nt8, nt9, nt10, nt11]

# ─────────────────────────────────────────────────────────────────────────────
# GRUPO 4 — Consultar Chamados
# ─────────────────────────────────────────────────────────────────────────────
g_consult = new_group("Consultar Chamados", 1400, 150)
cond_has_glpi = condition_block([("AND", [("glpiUserId", "Is set", "")])])
c_no_glpi = text_bubble("⚠️ Para consultar chamados, você precisa ter uma conta cadastrada no sistema.\n\nVoltando ao menu...")
c1 = text_bubble("🔍 Buscando seus chamados...")
c2 = webhook(f"{BACKEND}/api/tickets?glpiUserId={{{{glpiUserId}}}}&phone={{{{phone}}}}", "",
             {"summary": "ticketsSummary", "count": "ticketsCount"}, method="GET")
c3 = text_bubble("{{ticketsSummary}}")
cond_has_tickets = condition_block([("AND", [("ticketsCount", "Equal to", "0")])])
c4 = text_input("ticketChoice", placeholder="Número do chamado ou 0 para voltar")
cond_back = condition_block([("AND", [("ticketChoice", "Equal to", "0")])])
c5 = webhook(f"{BACKEND}/api/tickets/select", '{ "phone": "{{phone}}", "choice": {{ticketChoice}} }',
             {"found": "ticketFound", "detail": "ticketDetail"})
cond_ticket_found = condition_block([("AND", [("ticketFound", "Equal to", "true")])])
c6 = text_bubble("{{ticketDetail}}")
c7 = text_bubble("❌ Opção inválida. Digite um número da lista ou *0* para voltar:")
g_consult["blocks"] = [cond_has_glpi]

g_consult_list = new_group("Consultar Chamados - Lista", 2100, 150)
g_consult_list["blocks"] = [c1, c2, c3, cond_has_tickets]

g_consult_pick = new_group("Consultar Chamados - Escolha", 2800, 150)
g_consult_pick["blocks"] = [c4, cond_back]

g_consult_detail = new_group("Consultar Chamados - Detalhe", 3500, 100)
g_consult_detail["blocks"] = [c5, cond_ticket_found]

g_consult_invalid = new_group("Consultar Chamados - Inválido", 3500, 300)
g_consult_invalid["blocks"] = [c7]

# ─────────────────────────────────────────────────────────────────────────────
# GRUPO 5 — Onboarding
# ─────────────────────────────────────────────────────────────────────────────
g_onboarding = new_group("Onboarding", 1400, 600)
o1 = text_bubble("🆕 *Onboarding - Primeiro Acesso*\n\nDescreva brevemente o que você precisa para configurar seu acesso (ex: configurar e-mail, VPN, conta no sistema X...):")
o2 = text_input("onboardingDescription", placeholder="Descreva o que precisa...")
o3 = webhook(f"{BACKEND}/api/tickets",
             '{ "title": "Onboarding - Primeiro Acesso", "description": "{{onboardingDescription}}", "glpiUserId": {{glpiUserId}}, "categoryId": {{categoryId}} }',
             {"ticketId": "onboardingTicketId", "ticketUrl": "onboardingTicketUrl"})
o4 = text_bubble("✅ *Chamado de Onboarding #{{onboardingTicketId}} aberto!*\n\n🔗 {{onboardingTicketUrl}}\n\n⏳ Transferindo para um técnico...")
o5 = webhook(f"{BACKEND}/api/handoff",
             '{ "phone": "{{phone}}", "name": "{{fullName}}", "email": "{{email}}", "isAnonymous": false, "ticketId": {{onboardingTicketId}}, "ticketUrl": "{{onboardingTicketUrl}}", "subject": "Onboarding - Primeiro Acesso", "description": "{{onboardingDescription}}" }',
             {"conversationId": "conversationId"})
o6 = text_bubble("🤝 Tudo certo! Você foi transferido para um de nossos analistas. Pode continuar enviando mensagens por aqui.")
g_onboarding["blocks"] = [o1, o2, o3, o4, o5, o6]

# Nota: NÃO existe grupo de CSAT aqui. A API pública do Typebot não permite
# retomar uma sessão a partir de um grupo específico (só via bloco "Jump"
# dentro de uma sessão já em andamento), então a pesquisa de satisfação pós-
# handoff é feita direto pela ponte (backend/src/bridge/typebot-bridge.ts —
# resumeAtCsat/handleCsatReply), sem passar pelo Typebot.

# ═════════════════════════════════════════════════════════════════════════════
# EDGES — conecta tudo
# ═════════════════════════════════════════════════════════════════════════════
START_EVENT_ID = "s6yiyobtttaakirgjtmj58n5"  # já existente no typebot (evento Start)

start_edge = edge_start_to(START_EVENT_ID, g_id, b0_category)
start_event = {"id": START_EVENT_ID, "type": "start", "outgoingEdgeId": start_edge["id"],
               "graphCoordinates": {"x": 397.98, "y": -37.27}}
edge_block_to_block(b0_category, g_id, b1)
edge_block_to_block(b1, g_id, b2)
edge_block_to_block(b2, g_id, b3)
edge_block_to_block(b3, g_id, b4)
edge_block_to_block(b4, g_id, cond_found)
# condition: item0 = true -> found; else (fallback) -> not found
# (cada desfecho em seu próprio grupo — colocar como irmãos no mesmo grupo
# fazia o motor executar o próximo da lista independente da edge)
g_found = new_group("Identificação - Encontrado", 700, -250)
g_found["blocks"] = [b6_found]
g_notfound = new_group("Identificação - Não encontrado", 700, -400)
g_notfound["blocks"] = [b5_notfound]

edge_item_to(cond_found["id"], cond_found["items"][0]["id"], g_found, b6_found)
edges.append({"id": rid(), "from": {"blockId": cond_found["id"]}, "to": {"groupId": g_notfound["id"], "blockId": b5_notfound["id"]}})
cond_found["outgoingEdgeId"] = edges[-1]["id"]
edge_block_to_block(b6_found, g_menu, g_menu["blocks"][0])
# b5_notfound tem edge nenhuma (fim do fluxo)

# Menu
edge_block_to_block(g_menu["blocks"][0], g_menu, menu_choice_block)
edge_item_to(menu_choice_block["id"], menu_items[0], g_ticket, nt1)
edge_item_to(menu_choice_block["id"], menu_items[1], g_consult, cond_has_glpi)
edge_item_to(menu_choice_block["id"], menu_items[2], g_onboarding, o1)
edge_item_to(menu_choice_block["id"], menu_items[3], g_menu, b_bye)

# Novo Chamado
edge_block_to_block(nt1, g_ticket, nt2)
edge_block_to_block(nt2, g_ticket, nt3)
edge_block_to_block(nt3, g_ticket, nt4)
edge_block_to_block(nt4, g_ticket, nt5)
edge_block_to_block(nt5, g_ticket, nt6)
edge_block_to_block(nt6, g_ticket_open, nt8)

edge_block_to_block(nt8, g_ticket_open, nt9)
edge_block_to_block(nt9, g_ticket_open, nt10)
edge_block_to_block(nt10, g_ticket_open, nt11)

# Consultar Chamados
edge_item_to(cond_has_glpi["id"], cond_has_glpi["items"][0]["id"], g_consult_list, c1)
edges.append({"id": rid(), "from": {"blockId": cond_has_glpi["id"]}, "to": {"groupId": g_consult["id"], "blockId": c_no_glpi["id"]}})
cond_has_glpi["outgoingEdgeId"] = edges[-1]["id"]
g_consult["blocks"].append(c_no_glpi)
edge_block_to_block(c_no_glpi, g_menu, g_menu["blocks"][0])

edge_block_to_block(c1, g_consult_list, c2)
edge_block_to_block(c2, g_consult_list, c3)
edge_block_to_block(c3, g_consult_list, cond_has_tickets)
edges.append({"id": rid(), "from": {"blockId": cond_has_tickets["id"]}, "to": {"groupId": g_consult_pick["id"], "blockId": c4["id"]}})
cond_has_tickets["outgoingEdgeId"] = edges[-1]["id"]
edge_item_to(cond_has_tickets["id"], cond_has_tickets["items"][0]["id"], g_menu, g_menu["blocks"][0])

edge_block_to_block(c4, g_consult_pick, cond_back)
edge_item_to(cond_back["id"], cond_back["items"][0]["id"], g_menu, g_menu["blocks"][0])
edges.append({"id": rid(), "from": {"blockId": cond_back["id"]}, "to": {"groupId": g_consult_detail["id"], "blockId": c5["id"]}})
cond_back["outgoingEdgeId"] = edges[-1]["id"]

edge_block_to_block(c5, g_consult_detail, cond_ticket_found)
edge_item_to(cond_ticket_found["id"], cond_ticket_found["items"][0]["id"], g_consult_detail, c6)
edges.append({"id": rid(), "from": {"blockId": cond_ticket_found["id"]}, "to": {"groupId": g_consult_invalid["id"], "blockId": c7["id"]}})
cond_ticket_found["outgoingEdgeId"] = edges[-1]["id"]
g_consult_detail["blocks"].append(c6)
edge_block_to_block(c6, g_consult_pick, c4)  # loop de volta pra digitar outro número/"0"
edge_block_to_block(c7, g_consult_pick, c4)

# Onboarding
edge_block_to_block(o1, g_onboarding, o2)
edge_block_to_block(o2, g_onboarding, o3)
edge_block_to_block(o3, g_onboarding, o4)
edge_block_to_block(o4, g_onboarding, o5)
edge_block_to_block(o5, g_onboarding, o6)

# ═════════════════════════════════════════════════════════════════════════════
print(json.dumps({
    "groups": groups,
    "edges": edges,
    "variables": variables,
    "events": [start_event],
}, ensure_ascii=False))
