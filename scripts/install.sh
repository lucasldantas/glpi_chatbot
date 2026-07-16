#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Instalador interativo — GLPI WhatsApp Bot (Typebot Edition)
#
# Pergunta tudo que precisa (com orientação de onde conseguir cada valor),
# gera o .env, sobe a infraestrutura em estágios e pausa nos pontos que só
# você consegue fazer (criar conta, escanear QR Code, montar o fluxo visual).
#
# Uso: ./scripts/install.sh
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
cd "$(dirname "$0")/.."

# ═══ Visual ═══════════════════════════════════════════════════════════════════

C_RESET='\033[0m'; C_BOLD='\033[1m'; C_DIM='\033[2m'
C_BLUE='\033[34m'; C_CYAN='\033[36m'; C_GREEN='\033[32m'; C_YELLOW='\033[33m'; C_RED='\033[31m'

TOTAL_STEPS=15
CURRENT_STEP=0

hr() { printf "  ${C_BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${C_RESET}\n"; }

banner() {
  clear 2>/dev/null || true
  echo
  hr
  echo -e "  ${C_BOLD}  GLPI WhatsApp Bot${C_RESET}  ${C_DIM}•  Typebot Edition${C_RESET}"
  hr
  echo
}

progress() {
  local pct=$(( CURRENT_STEP * 100 / TOTAL_STEPS ))
  local filled=$(( CURRENT_STEP * 30 / TOTAL_STEPS ))
  local empty=$(( 30 - filled ))
  local bar=""
  for _ in $(seq 1 "$filled" 2>/dev/null || true); do bar+="█"; done
  for _ in $(seq 1 "$empty" 2>/dev/null || true); do bar+="░"; done
  echo -e "  ${C_DIM}Passo ${CURRENT_STEP}/${TOTAL_STEPS}${C_RESET}  [${C_CYAN}${bar}${C_RESET}] ${pct}%"
  echo
}

step() {
  CURRENT_STEP=$((CURRENT_STEP + 1))
  banner
  progress
  echo -e "  ${C_BOLD}${C_CYAN}$1${C_RESET}"
  echo
}

info()  { echo -e "  ${C_DIM}$1${C_RESET}" >&2; }
ok()    { echo -e "  ${C_GREEN}✔${C_RESET} $1" >&2; }
warn()  { echo -e "  ${C_YELLOW}⚠${C_RESET} $1" >&2; }
err()   { echo -e "  ${C_RED}✘${C_RESET} $1" >&2; }
guide() { echo -e "  ${C_DIM}→ $1${C_RESET}" >&2; }

pause() {
  echo
  read -rp "  Pressione ENTER para continuar... " _ || true
}

open_browser() {
  local url="$1"
  (command -v xdg-open >/dev/null 2>&1 && xdg-open "$url" >/dev/null 2>&1) || \
  (command -v open >/dev/null 2>&1 && open "$url" >/dev/null 2>&1) || \
  (command -v start >/dev/null 2>&1 && start "$url" >/dev/null 2>&1) || \
  (command -v cmd.exe >/dev/null 2>&1 && cmd.exe /c start "" "$url" >/dev/null 2>&1) || true
}

# ask "Pergunta" "default" -> devolve o valor no stdout (prompt vai pro stderr via read -p)
ask() {
  local prompt="$1" default="${2:-}" val
  if [ -n "$default" ]; then
    read -rp "  $prompt [$default]: " val
  else
    read -rp "  $prompt: " val
  fi
  echo "${val:-$default}"
}

ask_required() {
  local prompt="$1" default="${2:-}" val
  while true; do
    val=$(ask "$prompt" "$default")
    if [ -n "$val" ]; then echo "$val"; return; fi
    warn "Esse campo é obrigatório."
  done
}

gen_hex() { openssl rand -hex "$1"; }

# Valor atual do .env já existente (se houver), usado como default ao reperguntar
env_default() {
  local key="$1" fallback="${2:-}"
  if [ -f .env ]; then
    local val
    val=$(grep -E "^${key}=" .env 2>/dev/null | head -1 | cut -d= -f2- || true)
    val="${val%\"}"; val="${val#\"}"
    if [ -n "$val" ]; then echo "$val"; return; fi
  fi
  echo "$fallback"
}

find_free_port() {
  local start="$1" p
  for p in $(seq "$start" $((start + 15))); do
    if ! docker ps --format '{{.Ports}}' 2>/dev/null | grep -q ":${p}->"; then
      echo "$p"; return
    fi
  done
  echo "$start"
}

wait_for_http() {
  local url="$1" tries="${2:-30}" i=0
  until curl -sf -o /dev/null --max-time 3 "$url" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -ge "$tries" ] && return 1
    sleep 2
  done
  return 0
}

# aceita qualquer resposta HTTP (mesmo 302/500) como sinal de "processo no ar"
wait_for_any_response() {
  local url="$1" tries="${2:-40}" i=0 code
  until [ "$i" -ge "$tries" ]; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$url" 2>/dev/null || echo "000")
    [ "$code" != "000" ] && return 0
    i=$((i + 1))
    sleep 2
  done
  return 1
}

# docker compose up -d --build costuma recriar o Postgres como efeito colateral
# de subir qualquer outro serviço que dependa dele (condition: service_healthy)
# — e ocasionalmente essa recriação falha de forma passageira (lentidão do
# Docker/WSL). Tenta de novo antes de desistir, em vez de matar o instalador.
compose_up_retry() {
  local tries=3 attempt=1
  while [ "$attempt" -le "$tries" ]; do
    if docker compose "$@"; then
      return 0
    fi
    warn "docker compose up falhou (tentativa $attempt/$tries) — tentando de novo em 5s..."
    sleep 5
    attempt=$((attempt + 1))
  done
  err "docker compose up continuou falhando após $tries tentativas."
  return 1
}

# ═══ Pré-requisitos ═══════════════════════════════════════════════════════════

check_prereqs() {
  step "Verificando pré-requisitos"
  local missing=0
  for cmd in docker openssl curl python3; do
    if command -v "$cmd" >/dev/null 2>&1; then
      ok "$cmd encontrado"
    else
      err "$cmd não encontrado — instale antes de continuar"
      missing=1
    fi
  done
  if ! docker compose version >/dev/null 2>&1; then
    err "docker compose (v2) não encontrado"
    missing=1
  else
    ok "docker compose v2 encontrado"
  fi
  if [ "$missing" -eq 1 ]; then
    echo
    err "Instale o que falta e rode este script de novo."
    exit 1
  fi
  pause
}

# ═══ Passo 1 — Ambiente / provedor WhatsApp ══════════════════════════════════

choose_provider() {
  step "Qual ambiente você quer instalar?"
  echo -e "  ${C_BOLD}1${C_RESET} — Testes/Homologação  ${C_DIM}(gateway Evolution API, roda tudo local via QR Code)${C_RESET}"
  echo -e "  ${C_BOLD}2${C_RESET} — Produção            ${C_DIM}(gateway oficial Meta Cloud API, exige WABA já criado)${C_RESET}"
  echo
  local choice
  while true; do
    choice=$(ask "Escolha 1 ou 2" "$(env_default WHATSAPP_PROVIDER_CHOICE 1)")
    case "$choice" in
      1) PROVIDER="evolution"; PROFILE_ARGS="--profile testing"; break ;;
      2) PROVIDER="meta"; PROFILE_ARGS=""; break ;;
      *) warn "Digite 1 ou 2." ;;
    esac
  done
  ok "Ambiente escolhido: $([ "$PROVIDER" = "evolution" ] && echo "Testes (Evolution API)" || echo "Produção (Meta Cloud API)")"
  pause
}

# ═══ Passo 2 — Identidade do bot ══════════════════════════════════════════════

ask_bot_identity() {
  step "Identidade do Bot"
  guide "Esses textos aparecem nas mensagens que o bot manda no WhatsApp."
  echo
  BOT_COMPANY_NAME=$(ask_required "Nome da empresa" "$(env_default BOT_COMPANY_NAME "nossa empresa")")
  BOT_NAME=$(ask_required "Nome do assistente virtual" "$(env_default BOT_NAME "Assistente")")
  BOT_SUPPORT_TEAM=$(ask_required "Nome do time de suporte" "$(env_default BOT_SUPPORT_TEAM "Suporte TI")")
  echo
  guide "Pesquisa de satisfação (CSAT): pergunta uma nota de 1 a 10 por WhatsApp"
  guide "assim que o analista resolve o atendimento no Chatwoot."
  local csat_default="s"
  [ "$(env_default CSAT_ENABLED "true")" = "false" ] && csat_default="n"
  local csat_choice
  csat_choice=$(ask "Habilitar CSAT? (s/n)" "$csat_default")
  case "$csat_choice" in
    n|N|nao|não) CSAT_ENABLED="false" ;;
    *) CSAT_ENABLED="true" ;;
  esac
  echo
  guide "Avisos de inatividade: se o usuário parar de responder no meio do"
  guide "fluxo, o bot avisa duas vezes e depois encerra a sessão (reinicia do zero)."
  local idle_default="s"
  [ "$(env_default IDLE_NUDGE_ENABLED "true")" = "false" ] && idle_default="n"
  local idle_choice
  idle_choice=$(ask "Habilitar avisos de inatividade? (s/n)" "$idle_default")
  case "$idle_choice" in
    n|N|nao|não) IDLE_NUDGE_ENABLED="false" ;;
    *) IDLE_NUDGE_ENABLED="true" ;;
  esac
  IDLE_NUDGE_1_MINUTES=$(env_default IDLE_NUDGE_1_MINUTES 10)
  IDLE_NUDGE_2_MINUTES=$(env_default IDLE_NUDGE_2_MINUTES 20)
  IDLE_CLOSE_MINUTES=$(env_default IDLE_CLOSE_MINUTES 30)
}

# ═══ Passo 3 — GLPI ═══════════════════════════════════════════════════════════

ask_glpi() {
  step "Conexão com o GLPI"
  guide "GLPI_URL: URL do seu GLPI, sem barra no final (ex: https://glpi.suaempresa.com.br)"
  guide "GLPI_APP_TOKEN: GLPI → Configuração → Geral → aba API → Token da aplicação"
  guide "GLPI_USER_TOKEN: GLPI → Administração → Usuários → (usuário de serviço) → Token de acesso à API"
  echo
  GLPI_URL=$(ask_required "GLPI_URL" "$(env_default GLPI_URL)")
  GLPI_APP_TOKEN=$(ask_required "GLPI_APP_TOKEN" "$(env_default GLPI_APP_TOKEN)")
  GLPI_USER_TOKEN=$(ask_required "GLPI_USER_TOKEN" "$(env_default GLPI_USER_TOKEN)")
  echo
  guide "A categoria usada em TODOS os chamados abertos pelo bot (inclusive"
  guide "onboarding) não é configurada aqui — ela vive no próprio fluxo do"
  guide "Typebot (bloco \"Set variable\" no início do grupo \"Identificação\","
  guide "variável categoryId), editável direto no builder depois."
}

# ═══ Passo 4 — Chatwoot (config antes de subir) ══════════════════════════════

ask_chatwoot_prelim() {
  step "Chatwoot — configuração inicial"
  local default_frontend="http://localhost:3001"
  if [ "$PROVIDER" = "meta" ]; then default_frontend="https://atendimento.suaempresa.com.br"; fi
  guide "CHATWOOT_FRONTEND_URL: URL pela qual você (e os analistas) acessam o Chatwoot."
  CHATWOOT_FRONTEND_URL=$(ask_required "CHATWOOT_FRONTEND_URL" "$(env_default CHATWOOT_FRONTEND_URL "$default_frontend")")
  CHATWOOT_WEBHOOK_SECRET=$(env_default CHATWOOT_WEBHOOK_SECRET "$(gen_hex 16)")
}

# ═══ Passo 5 — Typebot (config antes de subir) ═══════════════════════════════

ask_typebot_prelim() {
  step "Typebot — configuração inicial"
  local default_builder="http://localhost:8081" default_viewer="http://localhost:8082"
  if [ "$PROVIDER" = "meta" ]; then
    default_builder="https://builder.suaempresa.com.br"
    default_viewer="https://bot.suaempresa.com.br"
  fi
  guide "E-mail que vai virar admin do Typebot assim que criar a conta."
  TYPEBOT_ADMIN_EMAIL=$(ask_required "TYPEBOT_ADMIN_EMAIL" "$(env_default TYPEBOT_ADMIN_EMAIL)")
  TYPEBOT_BUILDER_URL=$(ask_required "TYPEBOT_BUILDER_URL" "$(env_default TYPEBOT_BUILDER_URL "$default_builder")")
  TYPEBOT_VIEWER_URL=$(ask_required "TYPEBOT_VIEWER_URL" "$(env_default TYPEBOT_VIEWER_URL "$default_viewer")")

  if [ "$PROVIDER" = "evolution" ]; then
    TYPEBOT_DISABLE_SIGNUP="false"
    TYPEBOT_SMTP_HOST="maildev"; TYPEBOT_SMTP_PORT="1025"
    TYPEBOT_SMTP_USERNAME="dev@localhost"; TYPEBOT_SMTP_PASSWORD="dev"
    TYPEBOT_SMTP_FROM="Typebot <no-reply@localhost>"
    info "Login por e-mail vai usar um Maildev local (sem precisar de SMTP real) — explico no passo do Typebot."
  else
    TYPEBOT_DISABLE_SIGNUP="true"
    echo
    guide "Login do builder é por magic link — precisa de um SMTP de verdade em produção."
    TYPEBOT_SMTP_HOST=$(ask_required "TYPEBOT_SMTP_HOST" "$(env_default TYPEBOT_SMTP_HOST)")
    TYPEBOT_SMTP_PORT=$(ask_required "TYPEBOT_SMTP_PORT" "$(env_default TYPEBOT_SMTP_PORT 587)")
    TYPEBOT_SMTP_USERNAME=$(ask_required "TYPEBOT_SMTP_USERNAME" "$(env_default TYPEBOT_SMTP_USERNAME)")
    TYPEBOT_SMTP_PASSWORD=$(ask_required "TYPEBOT_SMTP_PASSWORD" "$(env_default TYPEBOT_SMTP_PASSWORD)")
    TYPEBOT_SMTP_FROM=$(ask_required "TYPEBOT_SMTP_FROM (ex: Suporte <no-reply@suaempresa.com.br>)" "$(env_default TYPEBOT_SMTP_FROM)")
  fi

  # Preenchido de verdade só depois de montar o fluxo (passo assistido no final)
  TYPEBOT_MAIN_ID=$(env_default TYPEBOT_MAIN_ID)
}

# ═══ Passo 6 — Gateway WhatsApp ═══════════════════════════════════════════════

ask_whatsapp_provider() {
  if [ "$PROVIDER" = "evolution" ]; then
    step "Evolution API (gateway de testes)"
    guide "Nome da instância — identifica esse número de WhatsApp na Evolution API."
    EVOLUTION_INSTANCE=$(ask_required "EVOLUTION_INSTANCE" "$(env_default EVOLUTION_INSTANCE "suporte-ti")")
    EVOLUTION_API_KEY=$(env_default EVOLUTION_API_KEY "$(gen_hex 16)")
    EVOLUTION_DB_PASSWORD=$(env_default EVOLUTION_DB_PASSWORD "$(gen_hex 16)")

    local current_port; current_port=$(env_default EVOLUTION_HOST_PORT 8080)
    if docker ps --format '{{.Ports}}' 2>/dev/null | grep -q ":${current_port}->"; then
      EVOLUTION_HOST_PORT=$(find_free_port 8080)
      warn "Porta ${current_port} já está em uso por outro container — usando ${EVOLUTION_HOST_PORT}."
    else
      EVOLUTION_HOST_PORT="$current_port"
    fi
    ok "Evolution API vai expor o manager em http://localhost:${EVOLUTION_HOST_PORT}/manager"
  else
    step "Meta Cloud API (gateway oficial, produção)"
    guide "Tudo isso vem do painel developers.facebook.com → seu App → WhatsApp → API Setup"
    echo
    META_WABA_ID=$(ask_required "META_WABA_ID" "$(env_default META_WABA_ID)")
    META_PHONE_NUMBER_ID=$(ask_required "META_PHONE_NUMBER_ID" "$(env_default META_PHONE_NUMBER_ID)")
    guide "Use um token PERMANENTE de System User, não o token de 24h do painel de testes."
    META_ACCESS_TOKEN=$(ask_required "META_ACCESS_TOKEN" "$(env_default META_ACCESS_TOKEN)")
    guide "App Settings → Basic → Chave secreta do aplicativo (App Secret)"
    META_APP_SECRET=$(ask_required "META_APP_SECRET" "$(env_default META_APP_SECRET)")
    META_VERIFY_TOKEN=$(env_default META_VERIFY_TOKEN "$(gen_hex 12)")
    info "META_VERIFY_TOKEN gerado automaticamente: $META_VERIFY_TOKEN (vai usar esse valor lá no painel da Meta depois)"
    echo
    guide "Nome/idioma do template aprovado usado fora da janela de 24h (ex: retomar após handoff)."
    META_WELCOME_TEMPLATE_NAME=$(ask_required "META_WELCOME_TEMPLATE_NAME" "$(env_default META_WELCOME_TEMPLATE_NAME "boas_vindas_suporte")")
    META_WELCOME_TEMPLATE_LANGUAGE=$(ask_required "META_WELCOME_TEMPLATE_LANGUAGE" "$(env_default META_WELCOME_TEMPLATE_LANGUAGE "pt_BR")")
    META_GRAPH_API_VERSION=$(env_default META_GRAPH_API_VERSION "v21.0")
  fi
}

# ═══ Passo 7 — Segredos de infraestrutura (automático) ═══════════════════════

gen_infra_secrets() {
  step "Gerando senhas e segredos de infraestrutura"
  info "Postgres, Redis, Chatwoot e Typebot — tudo gerado automaticamente, sem digitar nada."
  echo
  POSTGRES_PASSWORD=$(env_default POSTGRES_PASSWORD "$(gen_hex 16)")
  REDIS_PASSWORD=$(env_default REDIS_PASSWORD "$(gen_hex 16)")
  REDIS_PASSWORD_ENCODED="$REDIS_PASSWORD"
  CHATWOOT_DB_PASSWORD=$(env_default CHATWOOT_DB_PASSWORD "$(gen_hex 16)")
  CHATWOOT_SECRET_KEY=$(env_default CHATWOOT_SECRET_KEY "$(gen_hex 64)")
  TYPEBOT_DB_PASSWORD=$(env_default TYPEBOT_DB_PASSWORD "$(gen_hex 16)")
  # precisa ter <=32 caracteres — 16 bytes em hex = 32 caracteres, no limite exato
  TYPEBOT_ENCRYPTION_SECRET=$(env_default TYPEBOT_ENCRYPTION_SECRET "$(gen_hex 16)")
  SESSION_TTL_SECONDS=$(env_default SESSION_TTL_SECONDS 3600)
  ok "Segredos prontos."
}

# ═══ Passo 8 — Escrever .env ══════════════════════════════════════════════════

write_env() {
  step "Gravando o arquivo .env"

  if [ -f .env ]; then
    cp .env ".env.bak.$(date +%Y%m%d%H%M%S)"
    info "Backup do .env anterior salvo."
  fi

  {
    echo "# Gerado por scripts/install.sh em $(date '+%Y-%m-%d %H:%M:%S')"
    echo "WHATSAPP_PROVIDER=$PROVIDER"
    echo
    echo "BOT_COMPANY_NAME=\"$BOT_COMPANY_NAME\""
    echo "BOT_NAME=\"$BOT_NAME\""
    echo "BOT_SUPPORT_TEAM=\"$BOT_SUPPORT_TEAM\""
    echo
    echo "CSAT_ENABLED=$CSAT_ENABLED"
    echo
    echo "IDLE_NUDGE_ENABLED=$IDLE_NUDGE_ENABLED"
    echo "IDLE_NUDGE_1_MINUTES=$IDLE_NUDGE_1_MINUTES"
    echo "IDLE_NUDGE_2_MINUTES=$IDLE_NUDGE_2_MINUTES"
    echo "IDLE_CLOSE_MINUTES=$IDLE_CLOSE_MINUTES"
    echo
    echo "POSTGRES_PASSWORD=$POSTGRES_PASSWORD"
    echo "REDIS_PASSWORD=$REDIS_PASSWORD"
    echo "REDIS_PASSWORD_ENCODED=$REDIS_PASSWORD_ENCODED"
    echo "SESSION_TTL_SECONDS=$SESSION_TTL_SECONDS"
    echo
    echo "CHATWOOT_DB_PASSWORD=$CHATWOOT_DB_PASSWORD"
    echo "CHATWOOT_SECRET_KEY=$CHATWOOT_SECRET_KEY"
    echo "CHATWOOT_FRONTEND_URL=$CHATWOOT_FRONTEND_URL"
    echo "CHATWOOT_WEBHOOK_SECRET=$CHATWOOT_WEBHOOK_SECRET"
    echo "CHATWOOT_LOG_LEVEL=$(env_default CHATWOOT_LOG_LEVEL error)"
    echo "CHATWOOT_API_TOKEN=$(env_default CHATWOOT_API_TOKEN)"
    echo "CHATWOOT_ACCOUNT_ID=$(env_default CHATWOOT_ACCOUNT_ID 1)"
    echo "CHATWOOT_INBOX_ID=$(env_default CHATWOOT_INBOX_ID)"
    echo
    echo "GLPI_URL=$GLPI_URL"
    echo "GLPI_APP_TOKEN=$GLPI_APP_TOKEN"
    echo "GLPI_USER_TOKEN=$GLPI_USER_TOKEN"
    echo
    echo "TYPEBOT_DB_PASSWORD=$TYPEBOT_DB_PASSWORD"
    echo "TYPEBOT_ENCRYPTION_SECRET=$TYPEBOT_ENCRYPTION_SECRET"
    echo "TYPEBOT_ADMIN_EMAIL=$TYPEBOT_ADMIN_EMAIL"
    echo "TYPEBOT_BUILDER_URL=$TYPEBOT_BUILDER_URL"
    echo "TYPEBOT_VIEWER_URL=$TYPEBOT_VIEWER_URL"
    echo "TYPEBOT_DISABLE_SIGNUP=$TYPEBOT_DISABLE_SIGNUP"
    echo "TYPEBOT_SMTP_HOST=$TYPEBOT_SMTP_HOST"
    echo "TYPEBOT_SMTP_PORT=$TYPEBOT_SMTP_PORT"
    echo "TYPEBOT_SMTP_USERNAME=$TYPEBOT_SMTP_USERNAME"
    echo "TYPEBOT_SMTP_PASSWORD=$TYPEBOT_SMTP_PASSWORD"
    echo "TYPEBOT_SMTP_FROM=\"$TYPEBOT_SMTP_FROM\""
    echo "TYPEBOT_MAIN_ID=$TYPEBOT_MAIN_ID"
    echo

    if [ "$PROVIDER" = "evolution" ]; then
      echo "EVOLUTION_INSTANCE=$EVOLUTION_INSTANCE"
      echo "EVOLUTION_API_KEY=$EVOLUTION_API_KEY"
      echo "EVOLUTION_DB_PASSWORD=$EVOLUTION_DB_PASSWORD"
      echo "EVOLUTION_HOST_PORT=$EVOLUTION_HOST_PORT"
    else
      echo "META_GRAPH_API_VERSION=$META_GRAPH_API_VERSION"
      echo "META_WABA_ID=$META_WABA_ID"
      echo "META_PHONE_NUMBER_ID=$META_PHONE_NUMBER_ID"
      echo "META_ACCESS_TOKEN=$META_ACCESS_TOKEN"
      echo "META_VERIFY_TOKEN=$META_VERIFY_TOKEN"
      echo "META_APP_SECRET=$META_APP_SECRET"
      echo "META_WELCOME_TEMPLATE_NAME=$META_WELCOME_TEMPLATE_NAME"
      echo "META_WELCOME_TEMPLATE_LANGUAGE=$META_WELCOME_TEMPLATE_LANGUAGE"
    fi
  } > .env

  ok ".env gravado."
  pause
}

# ═══ Passo 9 — Preparar banco e (se testes) baixar Evolution API ════════════

prepare_sources() {
  step "Preparando banco de dados e fontes"
  ./scripts/generate-init-db.sh .env
  ok "scripts/init-db.sql gerado."

  if [ "$PROVIDER" = "evolution" ]; then
    ./scripts/fetch-evolution-source.sh
    ok "Fonte da Evolution API pronta."
  fi
  pause
}

# ═══ Passo 10 — Subir infraestrutura ═════════════════════════════════════════

bring_up_infra() {
  step "Subindo a infraestrutura (isso pode levar alguns minutos na 1ª vez)"
  local services="postgres redis chatwoot-web chatwoot-worker typebot-builder typebot-viewer"
  if [ "$PROVIDER" = "evolution" ]; then
    services="$services evolution-api maildev"
  fi

  # shellcheck disable=SC2086
  compose_up_retry $PROFILE_ARGS up -d --build $services

  echo
  info "Aguardando Postgres/Redis ficarem saudáveis..."
  local i=0
  until [ "$(docker compose ps postgres --format '{{.Health}}' 2>/dev/null)" = "healthy" ] && \
        [ "$(docker compose ps redis --format '{{.Health}}' 2>/dev/null)" = "healthy" ]; do
    i=$((i + 1))
    if [ "$i" -ge 30 ]; then err "Postgres/Redis demoraram demais para ficar saudáveis."; break; fi
    sleep 2
  done
  ok "Postgres e Redis prontos."

  info "Sincronizando senhas do banco de dados (evita falhas se o volume já existir)..."
  docker compose exec -T postgres psql -U postgres -c "ALTER USER chatwoot WITH PASSWORD '${CHATWOOT_DB_PASSWORD}';" >/dev/null 2>&1 || true
  docker compose exec -T postgres psql -U postgres -c "ALTER USER typebot WITH PASSWORD '${TYPEBOT_DB_PASSWORD}';" >/dev/null 2>&1 || true
  if [ "$PROVIDER" = "evolution" ]; then
    docker compose exec -T postgres psql -U postgres -c "ALTER USER evolution WITH PASSWORD '${EVOLUTION_DB_PASSWORD}';" >/dev/null 2>&1 || true
  fi

  info "Aguardando Chatwoot inicializar..."
  if wait_for_any_response "http://localhost:3001" 60; then
    ok "Chatwoot no ar."
  else
    warn "Chatwoot demorou para responder — segue mesmo assim, pode levar mais alguns segundos."
  fi

  info "Preparando banco de dados do Chatwoot (extensões + migrações)..."
  # vector (pgvector) precisa ser criada por um superuser — o usuário "chatwoot"
  # (owner do banco, sem superuser) não tem privilégio pra isso, e sem essa
  # extensão o db:chatwoot_prepare falha e o chatwoot-web entra em crash loop.
  docker compose exec -T postgres psql -U postgres -d chatwoot_production \
    -c "CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_stat_statements; CREATE EXTENSION IF NOT EXISTS pgcrypto;" >/dev/null 2>&1 || true
  # Sempre no ar (stdout+stderr) num arquivo — não despeja o log bruto do Rails
  # na tela; só mostra se a tarefa realmente falhar.
  local prepare_log; prepare_log=$(mktemp)
  if docker compose exec -T chatwoot-web bundle exec rails db:chatwoot_prepare >"$prepare_log" 2>&1; then
    ok "Banco do Chatwoot preparado."
  else
    err "db:chatwoot_prepare falhou — Chatwoot vai ficar em crash loop até isso ser corrigido."
    tail -20 "$prepare_log" 2>/dev/null || true
    warn "Corrija o erro acima e rode de novo: docker compose exec chatwoot-web bundle exec rails db:chatwoot_prepare"
  fi
  rm -f "$prepare_log"

  ok "Infraestrutura de pé."
  pause
}

# ═══ Passo 11 — Assistido: Chatwoot (conta + inbox + webhook) ════════════════

assisted_chatwoot() {
  step "PASSO ASSISTIDO — Criar conta e inbox no Chatwoot"
  echo -e "  ${C_BOLD}1.${C_RESET} Abra ${C_CYAN}${CHATWOOT_FRONTEND_URL}${C_RESET} e crie a conta de administrador"
  echo -e "  ${C_BOLD}2.${C_RESET} Vá em Settings → Inboxes → Add Inbox"
  if [ "$PROVIDER" = "evolution" ]; then
    echo -e "     Escolha o canal ${C_BOLD}API${C_RESET} (não existe integração nativa Evolution no Chatwoot)"
  else
    echo -e "     Escolha ${C_BOLD}WhatsApp → Cloud API${C_RESET} e informe o Phone Number ID / Access Token da Meta"
  fi
  echo -e "  ${C_BOLD}3.${C_RESET} Configure o webhook em Settings → Integrations → Webhooks → Add new webhook:"
  echo -e "     URL: ${C_CYAN}http://backend.internal:3000/webhook/chatwoot${C_RESET}"
  echo -e "     Eventos: ${C_BOLD}Conversation status changed${C_RESET} e ${C_BOLD}Message created${C_RESET}"
  open_browser "$CHATWOOT_FRONTEND_URL"
  pause

  echo -e "  ${C_DIM}Agora preciso de 3 valores pra terminar a configuração:${C_RESET}"
  guide "Account ID: número na URL (/app/accounts/{ID}/...)"
  CHATWOOT_ACCOUNT_ID=$(ask_required "CHATWOOT_ACCOUNT_ID" "$(env_default CHATWOOT_ACCOUNT_ID 1)")
  guide "Inbox ID: número na URL de Settings → Inboxes → (sua inbox)"
  CHATWOOT_INBOX_ID=$(ask_required "CHATWOOT_INBOX_ID" "$(env_default CHATWOOT_INBOX_ID)")
  guide "Access Token: clique no seu avatar → Profile Settings → Access Token"
  CHATWOOT_API_TOKEN=$(ask_required "CHATWOOT_API_TOKEN" "$(env_default CHATWOOT_API_TOKEN)")

  # atualiza só essas 3 linhas no .env já gerado
  sed -i \
    -e "s|^CHATWOOT_ACCOUNT_ID=.*|CHATWOOT_ACCOUNT_ID=$CHATWOOT_ACCOUNT_ID|" \
    -e "s|^CHATWOOT_INBOX_ID=.*|CHATWOOT_INBOX_ID=$CHATWOOT_INBOX_ID|" \
    -e "s|^CHATWOOT_API_TOKEN=.*|CHATWOOT_API_TOKEN=$CHATWOOT_API_TOKEN|" \
    .env
  ok "Chatwoot configurado."
}

# ═══ Passo 12 — Assistido: gateway WhatsApp ═══════════════════════════════════

assisted_whatsapp() {
  if [ "$PROVIDER" = "evolution" ]; then
    step "PASSO ASSISTIDO — Conectar o WhatsApp (Evolution API)"
    echo -e "  ${C_BOLD}1.${C_RESET} Abra ${C_CYAN}http://localhost:${EVOLUTION_HOST_PORT}/manager${C_RESET}"
    echo -e "  ${C_BOLD}2.${C_RESET} Faça login com a API Key Global:"
    echo -e "     ${C_YELLOW}${EVOLUTION_API_KEY}${C_RESET}"
    echo -e "  ${C_BOLD}3.${C_RESET} Create Instance → nome ${C_BOLD}${EVOLUTION_INSTANCE}${C_RESET} → integração Baileys"
    echo -e "  ${C_BOLD}4.${C_RESET} Escaneie o QR Code com o WhatsApp que vai atender"
    open_browser "http://localhost:${EVOLUTION_HOST_PORT}/manager"
    pause

    info "Verificando conexão..."
    local i=0 status="closed"
    while [ "$i" -lt 60 ]; do
      status=$(curl -s "http://localhost:${EVOLUTION_HOST_PORT}/instance/fetchInstances" \
        -H "apikey: ${EVOLUTION_API_KEY}" 2>/dev/null | grep -o '"connectionStatus":"[a-z]*"' | head -1 | cut -d'"' -f4 || echo "")
      if [ "$status" = "open" ]; then ok "WhatsApp conectado!"; return; fi
      printf '.'; sleep 3; i=$((i + 1))
    done
    echo
    warn "Não detectei a conexão ainda — confira se o QR foi escaneado e segue o processo mesmo assim."
  else
    step "PASSO ASSISTIDO — Configurar webhook na Meta"
    echo -e "  ${C_BOLD}1.${C_RESET} developers.facebook.com → seu App → WhatsApp → Configuration → Webhook"
    echo -e "  ${C_BOLD}2.${C_RESET} Callback URL: ${C_CYAN}https://<seu-backend-público>/webhook/whatsapp${C_RESET}"
    echo -e "  ${C_BOLD}3.${C_RESET} Verify Token: ${C_YELLOW}${META_VERIFY_TOKEN}${C_RESET}"
    echo -e "  ${C_BOLD}4.${C_RESET} Assine o campo ${C_BOLD}messages${C_RESET}"
    echo -e "  ${C_BOLD}5.${C_RESET} Confirme que o template ${C_BOLD}${META_WELCOME_TEMPLATE_NAME}${C_RESET} está APROVADO em WhatsApp Manager → Message Templates"
    pause
  fi
}

# ═══ Passo 13 — Assistido: Typebot (login + montar fluxo) ════════════════════

assisted_typebot() {
  step "PASSO ASSISTIDO — Login no Typebot"
  echo -e "  ${C_BOLD}1.${C_RESET} Abra ${C_CYAN}${TYPEBOT_BUILDER_URL}${C_RESET} e informe o e-mail ${C_BOLD}${TYPEBOT_ADMIN_EMAIL}${C_RESET}"
  if [ "$PROVIDER" = "evolution" ]; then
    echo -e "  ${C_BOLD}2.${C_RESET} O link de login chega no Maildev: ${C_CYAN}http://localhost:1080${C_RESET}"
  else
    echo -e "  ${C_BOLD}2.${C_RESET} O link de login chega no e-mail configurado (SMTP real)"
  fi
  echo -e "  ${C_BOLD}3.${C_RESET} Clique no link e confirme que caiu no dashboard do builder"
  echo
  info "Isso só precisa acontecer uma vez — é o que cria sua conta e workspace"
  info "no banco do Typebot. O fluxo completo (identificação, menu, novo chamado,"
  info "consultar chamados, onboarding, CSAT) é carregado automaticamente a"
  info "seguir, pronto — sem precisar montar bloco por bloco."
  open_browser "$TYPEBOT_BUILDER_URL"
  pause

  info "Carregando o fluxo pronto no seu workspace..."
  if ./scripts/load-typebot-flow.sh .env; then
    ok "Fluxo carregado e publicado automaticamente."
    guide "Abra ${TYPEBOT_BUILDER_URL} para ver/editar \"Suporte TI - Atendimento\" quando quiser."
  else
    warn "Não consegui carregar o fluxo automaticamente (talvez o login ainda não tenha sido concluído)."
    echo -e "  Rode manualmente depois: ${C_CYAN}./scripts/load-typebot-flow.sh .env${C_RESET}"
  fi

  TYPEBOT_MAIN_ID=$(env_default TYPEBOT_MAIN_ID)
}

# ═══ Passo 14 — Subir backend e relatório final ══════════════════════════════

start_backend_and_report() {
  step "Subindo o backend de integração"
  # shellcheck disable=SC2086
  compose_up_retry $PROFILE_ARGS up -d --build backend

  info "Aguardando /health responder..."
  if wait_for_http "http://localhost:3000/health" 40; then
    ok "Backend no ar."
  else
    warn "Backend ainda não respondeu — confira os logs: docker compose logs backend -f"
  fi

  banner
  echo -e "  ${C_BOLD}${C_GREEN}✔ Instalação concluída!${C_RESET}"
  echo
  echo -e "  ${C_BOLD}Serviços:${C_RESET}"
  printf "  %-18s %-10s %s\n" "SERVIÇO" "STATUS" "URL"
  local rows=(
    "postgres|interno"
    "redis|interno"
    "chatwoot-web|${CHATWOOT_FRONTEND_URL}"
    "typebot-builder|${TYPEBOT_BUILDER_URL}"
    "typebot-viewer|${TYPEBOT_VIEWER_URL}"
    "backend|http://localhost:3000"
  )
  if [ "$PROVIDER" = "evolution" ]; then
    rows+=("evolution-api|http://localhost:${EVOLUTION_HOST_PORT}/manager")
    rows+=("maildev|http://localhost:1080")
  fi
  for row in "${rows[@]}"; do
    local name="${row%%|*}" url="${row#*|}"
    local status
    status=$(docker compose ps "$name" --format '{{.State}}' 2>/dev/null || echo "?")
    if [ "$status" = "running" ]; then
      printf "  %-18s ${C_GREEN}%-10s${C_RESET} %s\n" "$name" "up" "$url"
    else
      printf "  %-18s ${C_YELLOW}%-10s${C_RESET} %s\n" "$name" "$status" "$url"
    fi
  done
  echo
  info "Comandos úteis: docker compose logs backend -f · docker compose ps"
  echo
}

# ═══ Execução ═════════════════════════════════════════════════════════════════

banner
echo -e "  Este assistente vai te guiar por toda a instalação, perguntando cada"
echo -e "  valor necessário (com orientação de onde conseguir) e pausando nos"
echo -e "  pontos que só você consegue fazer (criar conta, escanear QR, montar o fluxo)."
pause

check_prereqs
choose_provider
ask_bot_identity
ask_glpi
ask_chatwoot_prelim
ask_typebot_prelim
ask_whatsapp_provider
gen_infra_secrets
write_env
prepare_sources
bring_up_infra
assisted_chatwoot
assisted_whatsapp
assisted_typebot
start_backend_and_report
