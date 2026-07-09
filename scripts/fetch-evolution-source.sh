#!/usr/bin/env bash
# Baixa o código-fonte da Evolution API (necessário só no ambiente de
# testes/homologação — em produção, com WHATSAPP_PROVIDER=meta, este
# container nem sobe). Mesmo procedimento usado no protótipo (install.sh).
set -euo pipefail

cd "$(dirname "$0")/.."

EVOLUTION_VERSION="2.3.7"
EVOLUTION_SRC="evolution-api-src"
EVOLUTION_URL="https://github.com/EvolutionAPI/evolution-api/archive/refs/tags/${EVOLUTION_VERSION}.tar.gz"

if [[ -d "$EVOLUTION_SRC" && -f "$EVOLUTION_SRC/Dockerfile" ]]; then
  echo "Evolution API já presente em $EVOLUTION_SRC — pulando download."
  exit 0
fi

TMP_TAR="evolution-api-${EVOLUTION_VERSION}.tar.gz"
echo "Baixando Evolution API ${EVOLUTION_VERSION}..."
curl -fsSL "$EVOLUTION_URL" -o "$TMP_TAR"

mkdir -p "$EVOLUTION_SRC"
tar -xzf "$TMP_TAR" -C "$EVOLUTION_SRC" --strip-components=1
rm -f "$TMP_TAR"

echo "Evolution API ${EVOLUTION_VERSION} extraída em $EVOLUTION_SRC."
