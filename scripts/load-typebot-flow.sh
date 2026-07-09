#!/usr/bin/env bash
# Injeta typebot/flow-template.json (fluxo completo: identificação, menu,
# novo chamado, consultar chamados, onboarding, CSAT) direto no banco
# do Typebot, associado ao workspace do usuário já logado no builder —
# sem precisar montar bloco por bloco na UI.
#
# Pré-requisito: alguém já ter feito login pelo menos uma vez no builder
# (é isso que cria o User + Workspace no banco do Typebot).
#
# ATENÇÃO: roda em modo "substituir" — se já existir um typebot chamado
# "Suporte TI - Atendimento" neste workspace, ele é APAGADO e recriado a
# partir do template. Rodar de novo depois de editar o fluxo na UI descarta
# essas edições. Use só na primeira carga, ou se quiser resetar de propósito.
#
# Uso: ./scripts/load-typebot-flow.sh [.env]
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE="${1:-.env}"
if [ ! -f "$ENV_FILE" ]; then
  echo "Arquivo $ENV_FILE não encontrado." >&2
  exit 1
fi

set -a
source "$ENV_FILE"
set +a

TEMPLATE="typebot/flow-template.json"
if [ ! -f "$TEMPLATE" ]; then
  echo "$TEMPLATE não encontrado." >&2
  exit 1
fi

BOT_NAME_LABEL="Suporte TI - Atendimento"

echo "Procurando o workspace de ${TYPEBOT_ADMIN_EMAIL}..."
WORKSPACE_ID=$(docker compose exec -T postgres psql -U typebot -d typebot -t -A -c "
  SELECT w.id FROM \"Workspace\" w
  JOIN \"MemberInWorkspace\" m ON m.\"workspaceId\" = w.id
  JOIN \"User\" u ON u.id = m.\"userId\"
  WHERE u.email = '${TYPEBOT_ADMIN_EMAIL}'
  ORDER BY w.\"createdAt\" ASC LIMIT 1;
" 2>/dev/null | tr -d '[:space:]')

if [ -z "$WORKSPACE_ID" ]; then
  echo "Não encontrei workspace para ${TYPEBOT_ADMIN_EMAIL}." >&2
  echo "Faça login pelo menos uma vez em ${TYPEBOT_BUILDER_URL} antes de rodar este script." >&2
  exit 1
fi
echo "Workspace encontrado: $WORKSPACE_ID"

TYPEBOT_ID=$(openssl rand -hex 12)
PUBLIC_TYPEBOT_ID=$(openssl rand -hex 12)
PUBLIC_SLUG="suporte-ti-$(openssl rand -hex 4)"

OUT_SQL="scripts/.load-typebot-flow.sql"
python3 scripts/generate_typebot_sql.py "$TEMPLATE" "$TYPEBOT_ID" "$PUBLIC_TYPEBOT_ID" \
  "$PUBLIC_SLUG" "$WORKSPACE_ID" "$BOT_NAME_LABEL" "$OUT_SQL"

echo "Gravando fluxo no banco..."
docker compose exec -T postgres psql -U typebot -d typebot < "$OUT_SQL"
rm -f "$OUT_SQL"

sed -i "s|^TYPEBOT_MAIN_ID=.*|TYPEBOT_MAIN_ID=${PUBLIC_SLUG}|" "$ENV_FILE"

echo "Fluxo carregado! TYPEBOT_MAIN_ID=${PUBLIC_SLUG}"
echo "Abra ${TYPEBOT_BUILDER_URL} para ver/editar o fluxo \"${BOT_NAME_LABEL}\"."
