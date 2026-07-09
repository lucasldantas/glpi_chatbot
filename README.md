# GLPI WhatsApp Bot — Typebot Edition

Bot de atendimento via WhatsApp que abre e consulta chamados no **GLPI**,
conversa através de um fluxo **Typebot** (self-hosted) e transfere para
atendimento humano no **Chatwoot** quando necessário.

## Funcionalidades

- 🎫 **Abertura e consulta de chamados no GLPI** direto pelo WhatsApp
- 💬 **Fluxo conversacional no Typebot** — editável visualmente ou via script (`typebot/build_flow.py`)
- 🙋 **Handoff para atendimento humano** no Chatwoot, com contexto do chamado já anexado à conversa
- ⭐ **Pesquisa de satisfação (CSAT)** automática por WhatsApp após o atendimento
- ⏰ **Avisos de inatividade** — se o usuário parar de responder no meio do fluxo, o bot avisa em até 2 estágios e encerra a sessão automaticamente
- 📎 **Anexo de foto/arquivo** ao abrir um chamado
- 🔌 **Gateway de WhatsApp intercambiável** — Evolution API (testes, via QR Code) ou API oficial da Meta Cloud API (produção)
- 🧙 **Instalador interativo** (`scripts/install.sh`) — pergunta cada credencial, sobe toda a infraestrutura via Docker Compose e guia os passos manuais (login, QR Code, webhook)

## Instalação

Pré-requisitos: `docker`, `docker compose` (v2), `openssl`, `curl`, `python3`.

```bash
git clone https://github.com/lucasldantas/glpi_chatbot.git && cd glpi_chatbot && bash scripts/install.sh
```

O instalador pergunta tudo que precisa (ambiente de testes ou produção,
identidade do bot, credenciais do GLPI/Chatwoot/Typebot/WhatsApp), gera o
`.env`, sobe a infraestrutura via Docker Compose e pausa nos pontos que só
você consegue fazer manualmente (criar conta, escanear QR Code do WhatsApp,
etc.).

## Documentação

Detalhes de arquitetura, contrato de API, estrutura do fluxo do Typebot e
checklist de migração testes → produção: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
