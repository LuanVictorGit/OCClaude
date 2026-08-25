# OCClaude

<p align="center">
  <strong>Proxy local zero-config para usar qualquer modelo do OpenCode no Claude CLI</strong><br>
  Sem pagar Anthropic. Só <code>npm start</code> + 1 arquivo de config.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node-%3E%3D18-339933?logo=nodedotjs&logoColor=white" alt="Node >=18">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT">
  <img src="https://img.shields.io/badge/version-0.1.0-orange" alt="0.1.0">
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="platform">
  <img src="https://img.shields.io/badge/dependencies-1-green" alt="1 dep">
</p>

> **Aviso:** Projeto independente, não oficial. Sem afiliação com Anthropic ou OpenCode.

```
Você → Claude CLI → OCClaude (http://localhost:20128) → OpenCode / OpenAI / Anthropic → Modelo
                   ↳ tradução automática · streaming SSE · tool_use
```

---

## ✨ Por que OCClaude?

| Recurso | Detalhe |
|---|---|
| **Zero config** | `npm start` já sobe em `opencode` + `https://opencode.ai/zen/v1` |
| **Roteamento Zen automático** | Detecta o modelo e escolhe `/responses`, `/messages` ou `/chat/completions` sozinho |
| **Tradução total** | Anthropic ↔ OpenAI ↔ Responses API (texto, imagem, `tool_use`/`tool_calls`, `system`, `stop_sequences`) |
| **Streaming real** | SSE traduzido evento-a-evento (`message_start` → `content_block_delta` → `message_stop`) |
| **Leve** | Sem Express, 1 dependência (`dotenv`), Node 18+ ESM |
| **Compatível** | Funciona com OpenCode, OpenAI oficial, Anthropic direto e qualquer API OpenAI-compatível |

---

## 🗺️ Como funciona

```mermaid
flowchart LR
    A[Claude CLI<br>POST /v1/messages] --> B[OCClaude :20128]
    B --> C{model-router}
    C -->|muse-spark / gpt / grok| D[/v1/responses<br>Responses API/]
    C -->|claude / qwen3| E[/v1/messages<br>Anthropic nativo/]
    C -->|deepseek / glm / kimi<br>minimax / outros| F[/v1/chat/completions/]
    D & E & F --> G[(Upstream)]
    G --> B --> A
```

1. Claude CLI acha que fala com a Anthropic (`POST /v1/messages`).
2. OCClaude resolve o modelo via `MODEL_MAP` e `model-router`.
3. Traduz Anthropic → formato do upstream na ida e de volta — incluindo streaming e `tool_use`.

---

## 🚀 Começo rápido (30 segundos)

```bash
git clone https://github.com/LuanVictorGit/OCClaude.git
cd OCClaude
npm install
npm start
# → [INFO] OCClaude proxy ouvindo em http://127.0.0.1:20128
```

Em `settings.json` do Claude CLI:

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://localhost:20128",
    "ANTHROPIC_AUTH_TOKEN": "qualquer-valor",
    "ANTHROPIC_MODEL": "opencode/claude-sonnet-4-5"
  }
}
```

Pronto — `claude` já usa o modelo do OpenCode. 👇 passo a passo completo abaixo para leigos.

---

## 📚 Índice

- [O que você precisa](#-o-que-você-precisa)
- [Passo a passo completo (copia e cola)](#-passo-a-passo-completo-copia-e-cola)
- [Como trocar de modelo](#-como-trocar-de-modelo)
- [Teste de 10 segundos](#-como-saber-se-deu-certo-teste-de-10-segundos)
- [Preciso configurar o .env?](#-preciso-configurar-o-env)
- [Roteamento automático Zen](#-roteamento-automático-zen)
- [Solução de problemas](#-solução-de-problemas)
- [Perguntas frequentes](#-perguntas-frequentes)
- [Configuração avançada](#-configuração-avançada-opcional)
- [Endpoints](#-endpoints-e-detalhes-técnicos)
- [Desenvolvimento](#-desenvolvimento)
- [Como contribuir](#-como-contribuir)
- [Licença](#-licença)

---

## 📦 O que você precisa

| Item | Como verificar | Onde baixar |
|---|---|---|
| **Node.js 18+** | `node --version` → `v18.x` ou maior | https://nodejs.org (LTS) |
| **Claude CLI** | `claude --version` | https://docs.anthropic.com/en/docs/claude-code |
| **API key** do provedor | Só se o provedor exigir (OpenCode pode vir do `opencode.json`) | Painel do provedor |
| **Git** (opcional) | `git --version` | https://git-scm.com/downloads |

> Windows, macOS e Linux funcionam. Só muda o caminho do `settings.json`.

---

## 👣 Passo a passo completo (copia e cola)

> Use **2 janelas de terminal**: uma fica com o proxy ligado, a outra para usar o `claude`.

### Passo 1 — Baixar

```bash
git clone https://github.com/LuanVictorGit/OCClaude.git
cd OCClaude
npm install
```

> Sem Git? No GitHub clique `Code → Download ZIP`, extraia e rode só `npm install` dentro da pasta.

### Passo 2 — Ligar o proxy (deixe esta janela aberta)

```bash
npm start
```

Saída esperada:

```
[INFO] OCClaude proxy ouvindo em http://127.0.0.1:20128
[INFO] Upstream: opencode @ https://opencode.ai/zen/v1
[INFO] Modelo padrão: opencode/claude-sonnet-4-5
```

- ✅ Deixe esta janela aberta — fechar derruba o proxy.
- ❌ `Porta 20128 já em uso` → veja [Solução de problemas](#-solução-de-problemas).
- Para parar: `Ctrl + C` nessa janela.

Confirme em outra janela:

```bash
curl http://localhost:20128/health
# {"status":"ok","name":"occlaude","version":"0.1.0","upstream":"opencode","port":20128}
```

Também abre no navegador: http://localhost:20128/health

### Passo 3 — Configurar o Claude CLI (único arquivo)

| Sistema | Caminho |
|---|---|
| **Windows** | `%USERPROFILE%\.claude\settings.json` |
| **macOS / Linux** | `~/.claude/settings.json` |

Se não existir, crie o arquivo. Para abrir rápido:

- Windows (Bloco de Notas): `Arquivo → Abrir` → cole `%USERPROFILE%\.claude\settings.json` → filtro `Todos os arquivos (*.*)`
- Terminal: `code ~/.claude/settings.json` ou `notepad %USERPROFILE%\.claude\settings.json`

Cole exatamente isso (troque só o modelo se quiser):

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://localhost:20128",
    "ANTHROPIC_AUTH_TOKEN": "qualquer-valor",
    "ANTHROPIC_MODEL": "opencode/claude-sonnet-4-5",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "opencode/claude-haiku-4-5",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "opencode/claude-sonnet-4-5",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "opencode/claude-opus-4-5"
  }
}
```

| Linha | O que é | Mexer? |
|---|---|---|
| `ANTHROPIC_BASE_URL` | Aponta o Claude para o proxy local | **Não mude** — `http://localhost:20128` |
| `ANTHROPIC_AUTH_TOKEN` | Senha local Claude ↔ proxy. Se `AUTH_TOKEN` vazio (padrão), pode ser qualquer texto | Deixe `qualquer-valor` |
| `ANTHROPIC_MODEL` | **Modelo do OpenCode** — ex: `opencode/gpt-4o`, `opencode/qwen3-coder` | **Sim** |
| `ANTHROPIC_DEFAULT_*` | Atalhos Haiku/Sonnet/Opus | Pode deixar igual |

> JSON: toda linha em `env` termina com `,` exceto a última. Erro de JSON → confira vírgulas/aspas/chaves em https://jsonlint.com.

Exemplos de modelo (só trocar `ANTHROPIC_MODEL`):

```json
"ANTHROPIC_MODEL": "opencode/gpt-4o-mini"
"ANTHROPIC_MODEL": "opencode/qwen3-coder"
"ANTHROPIC_MODEL": "opencode/deepseek-v3"
"ANTHROPIC_MODEL": "muse-spark-1.2-contributor-free"
```

> `opencode/` é opcional — `muse-spark-1.2-contributor-free` e `opencode/muse-spark-1.2-contributor-free` são equivalentes (prefixo é removido automaticamente).

Depois de salvar, **feche e abra o terminal** (ou nova janela) para recarregar.

### Passo 4 — Usar

Na segunda janela (proxy ainda rodando na primeira):

```bash
claude
claude --model sonnet
claude --model opencode/gpt-4o
```

Pergunte `qual modelo você está usando?` para confirmar. Não precisa `--model` toda vez — `ANTHROPIC_MODEL` já é o padrão.

---

## 🔄 Como trocar de modelo

**1. Recomendado — `settings.json`:**
Mude `ANTHROPIC_MODEL`, salve, reabra o terminal.

**2. Por sessão:**
```bash
claude --model opencode/deepseek-v3
```

**3. Apelidos — `MODEL_MAP` no `.env` (avançado):**
```env
MODEL_MAP={"sonnet":"opencode/claude-sonnet-4-5","haiku":"opencode/claude-haiku-4-5","opus":"opencode/claude-opus-4-5"}
```
Aí `claude --model sonnet` vira `opencode/claude-sonnet-4-5`. Sem `MODEL_MAP`, o ID é enviado como está.

---

## ✅ Como saber se deu certo (teste de 10 segundos)

```bash
curl http://localhost:20128/health
# {"status":"ok",...}
```

Teste real (sem Claude CLI):

```bash
curl http://localhost:20128/v1/messages ^
  -H "Content-Type: application/json" ^
  -H "x-api-key: test" ^
  -d "{\"model\":\"opencode/claude-sonnet-4-5\",\"max_tokens\":50,\"messages\":[{\"role\":\"user\",\"content\":\"Diga olá em português\"}]}"
# → {"content":[{"type":"text","text":"Olá!"}]}
```
> macOS/Linux: troque `^` por `\`.

Streaming:

```bash
curl -N http://localhost:20128/v1/messages ^
  -H "Content-Type: application/json" ^
  -H "x-api-key: test" ^
  -d "{\"model\":\"opencode/claude-sonnet-4-5\",\"stream\":true,\"max_tokens\":100,\"messages\":[{\"role\":\"user\",\"content\":\"Conte até 5\"}]}"
# → message_start, content_block_delta, message_stop
```

---

## ⚙️ Preciso configurar o .env?

**Não, para OpenCode.** Os padrões já funcionam:

- `PORT=20128`, `HOST=127.0.0.1`, `UPSTREAM_TYPE=opencode`
- `UPSTREAM_BASE_URL=https://opencode.ai/zen/v1`
- `DEFAULT_MODEL=opencode/claude-sonnet-4-5`, `AUTH_TOKEN=` (aceita qualquer token)

**Só mexa se precisar:**

- Mudar porta, usar outro provedor, definir `UPSTREAM_API_KEY`, criar `MODEL_MAP` ou `AUTH_TOKEN`.

```bash
cp .env.example .env
notepad .env   # ou code .env
```

> Nunca commite `.env` — já está no `.gitignore`.

---

## 🧭 Roteamento automático Zen

O proxy detecta o modelo e escolhe o endpoint certo em `https://opencode.ai/zen/v1` — você não troca `UPSTREAM_TYPE` para mudar de modelo.

| Prefixo do modelo | Endpoint | API |
|---|---|---|
| `muse-spark-*`, `gpt-*`, `grok-*` | `/v1/responses` | Responses API (`src/adapters/anthropic-to-responses.js` ↔ `responses-to-anthropic.js`) |
| `claude-*`, `qwen3*` | `/v1/messages` | Anthropic nativo (pass-through) |
| `deepseek-*`, `glm-*`, `kimi-*`, `minimax-*`, outros | `/v1/chat/completions` | Chat Completions (`anthropic-to-openai.js` ↔ `openai-to-anthropic.js`) |

Lógica central em `src/utils/model-router.js`. O prefixo `opencode/` é sempre removido antes do roteamento.

---

## 🛠️ Solução de problemas

<details>
<summary><strong>Porta 20128 já em uso / EADDRINUSE</strong></summary>

Windows:
```bash
netstat -ano | findstr 20128
taskkill /PID <PID> /F
```
macOS/Linux:
```bash
lsof -i :20128
kill -9 <PID>
```
Ou mude a porta: `PORT=20129` no `.env` **e** `ANTHROPIC_BASE_URL=http://localhost:20129` no `settings.json`, depois `npm start`.
</details>

<details>
<summary><strong>401 Unauthorized / invalid token</strong></summary>

`AUTH_TOKEN` no `.env` diferente de `ANTHROPIC_AUTH_TOKEN` no `settings.json`. Solução simples: deixe `AUTH_TOKEN=` vazio no `.env`, qualquer valor no `settings.json`, reinicie o proxy (`Ctrl+C` → `npm start`) e abra novo terminal para o `claude`.
</details>

<details>
<summary><strong>Upstream 401/403 — chave do provedor inválida</strong></summary>

Confira `UPSTREAM_API_KEY` no `.env` e teste direto no provedor. Se usa OpenCode local sem chave, deixe vazio.
</details>

<details>
<summary><strong>Modelo não encontrado / model_not_found</strong></summary>

Confira o ID exato: `curl http://localhost:20128/v1/models` ou `curl https://opencode.ai/zen/v1/models -H "Authorization: Bearer SUA_KEY"`. Copie o ID exato (ex: `muse-spark-1.2-contributor-free`, não `muse-spark`).
</details>

<details>
<summary><strong>Not Found / Unexpected token 'N'</strong></summary>

Versão antiga usava `https://api.opencode.ai` (errado). Atualize: `git pull && npm install` ou troque no `.env` para `UPSTREAM_BASE_URL=https://opencode.ai/zen/v1`.
</details>

<details>
<summary><strong>Timeout 504 / demora muito</strong></summary>

Aumente `REQUEST_TIMEOUT_MS=300000` no `.env` ou tente um modelo menor.
</details>

<details>
<summary><strong>Claude ignora ANTHROPIC_BASE_URL</strong></summary>

Feche todas as janelas, reabra, valide o JSON em https://jsonlint.com e confirme `curl http://localhost:20128/health` retorna `ok`.
</details>

---

## ❓ Perguntas frequentes

**Preciso deixar o proxy ligado sempre?** Sim — `npm start` com a janela aberta enquanto usar o `claude`.

**Posso usar OpenAI / Anthropic / DeepSeek além do OpenCode?** Sim — só mude o `.env`:
```env
UPSTREAM_TYPE=anthropic
UPSTREAM_BASE_URL=https://api.anthropic.com
UPSTREAM_API_KEY=sk-ant-...
```
ou
```env
UPSTREAM_TYPE=openai
UPSTREAM_BASE_URL=https://api.openai.com
UPSTREAM_API_KEY=sk-...
```

**MODEL_MAP é obrigatório?** Não — ID completo no `settings.json` já funciona.

**Preciso pôr API key no settings.json?** Não — chave fica no `.env` (`UPSTREAM_API_KEY`). `ANTHROPIC_AUTH_TOKEN` é só senha local.

**Funciona com tools/agents (tool_use)?** Sim — traduzido nos dois sentidos, com streaming.

**Consome créditos da Anthropic?** Não, enquanto `ANTHROPIC_BASE_URL=http://localhost:20128`.

---

## 🔧 Configuração avançada (opcional)

Todas via `.env` ou env do sistema (ver `.env.example` comentado).

| Variável | Padrão | Descrição |
|---|---|---|
| `PORT` | `20128` | Porta do proxy |
| `HOST` | `127.0.0.1` | Host (`0.0.0.0` para rede) |
| `UPSTREAM_TYPE` | `opencode` | `anthropic` \| `openai` \| `opencode` |
| `UPSTREAM_BASE_URL` | `https://opencode.ai/zen/v1` | URL base (sem `/v1/messages`) |
| `UPSTREAM_API_KEY` | _(vazio)_ | Chave do upstream |
| `DEFAULT_MODEL` | `opencode/claude-sonnet-4-5` | Fallback quando Claude não envia `model` |
| `MODEL_MAP` | `{}` | JSON de apelidos — ex: `{"sonnet":"opencode/claude-sonnet-4-5"}` |
| `REQUEST_TIMEOUT_MS` | `120000` | Timeout por requisição (ms) |
| `AUTH_TOKEN` | _(vazio)_ | Se definido, valida `Authorization`/`x-api-key` do Claude |
| `LOG_LEVEL` | `info` | `debug` \| `info` \| `warn` \| `error` |

---

## 🔌 Endpoints e detalhes técnicos

| Método | Rota | Descrição |
|---|---|---|
| `GET` | `/` e `/health` | Healthcheck `{status:"ok"}` |
| `POST` | `/v1/messages` | **Principal** — Anthropic Messages (com/sem `stream:true`) |
| `POST` | `/v1/messages/count_tokens` | Estimativa (4 chars ≈ 1 token) |
| `GET` | `/v1/models` | Lista modelos/aliases |
| `POST` | `/v1/chat/completions` | Compat. OpenAI (quando `openai`/`opencode`) |

```
occlaude/
├── src/
│   ├── config/        # env + MODEL_MAP
│   ├── server/        # http.createServer, roteamento, SSE
│   ├── providers/     # anthropic (pass-through) · openai/opencode (chat + responses + Zen)
│   ├── adapters/      # anthropic↔openai · anthropic↔responses (mensagens, tools, streaming)
│   ├── utils/         # logger · sse · model-router (detecção Zen)
│   └── index.js
├── test/
├── .env.example
└── package.json
```

Adicionar novo provider: ver `CLAUDE.md`.

---

## 🧪 Desenvolvimento

```bash
npm install
npm test          # node:test
npm run dev       # watch mode
npm start         # produção local
```

Checklist antes de push:

```bash
node --check src/**/*.js
npm test
git diff   # sem segredos / .env
```

---

## 🤝 Como contribuir

1. Fork + branch: `git checkout -b feat/minha-feature`
2. Implemente com testes (`npm test`)
3. Commits semânticos: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`
4. Atualize `README.md` e `CLAUDE.md` se mudar comportamento público
5. `npm test` passando e `git diff` sem segredos → PR

---

## 📄 Licença

MIT — veja [LICENSE](./LICENSE).
