#!/usr/bin/env bash
# Gera scripts/init-db.sql a partir do template, substituindo as senhas do
# arquivo .env ativo. Rode isso ANTES do primeiro `docker compose up` (e de
# novo sempre que trocar alguma senha de banco), pois o Postgres só executa
# scripts de docker-entrypoint-initdb.d/ na primeira inicialização do volume.
set -euo pipefail

cd "$(dirname "$0")/.."

ENV_FILE="${1:-.env}"
if [ ! -f "$ENV_FILE" ]; then
  echo "Arquivo $ENV_FILE não encontrado. Copie .env.example (ou .env.testing.example / .env.production.example) para $ENV_FILE e preencha antes de continuar." >&2
  exit 1
fi

set -a
source "$ENV_FILE"
set +a

envsubst '${EVOLUTION_DB_PASSWORD} ${CHATWOOT_DB_PASSWORD} ${TYPEBOT_DB_PASSWORD}' \
  < scripts/init-db.sql.template > scripts/init-db.sql

echo "scripts/init-db.sql gerado a partir de $ENV_FILE."
