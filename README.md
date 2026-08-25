# OCClaude

Proxy local gratuito em Node.js que permite usar modelos do **OpenCode** (e qualquer provedor OpenAI/Anthropic compatível) através do **Claude CLI**.

> **Aviso:** OCClaude é um projeto independente e não oficial. Não possui afiliação com a Anthropic ou com a equipe do OpenCode.

```
Claude CLI  →  OCClaude (localhost:20128)  →  OpenCode / OpenAI / Anthropic  →  Modelo
              (adapta formato, streaming, erros)
```

## Como funciona

1. O **Claude CLI** envia requisições no formato **Anthropic Messages API** (`POST /v1/messages`, streaming SSE opcional).
2. **OCClaude** recebe, identifica o modelo solicitado, aplica o `MODEL_MAP` e escolhe o provider configurado.
3. Encaminha para o **upstream** (OpenCode Zen, OpenAI, Anthropic ou qualquer API compatível), traduzindo o formato quando necessário:
   - `anthropic` → repassa direto (pass-through), preservando streaming.
   - `openai` / `opencode` → traduz `anthropic → openai` na ida e `openai → anthropic` na volta, incluindo streaming SSE e `tool_use`/`tool_calls`.
4. Converte erros e códigos HTTP para o formato esperado pelo Claude CLI.

Arquitetura modular: adicionar um novo provedor requer apenas um arquivo em `src/providers/`.

## Requisitos

- Node.js >= 18
- npm
- Conta/configuração em um provedor suportado (OpenCode, OpenAI, Anthropic, DeepSeek via endpoint Anthropic, etc.)

## Instalação

```bash
git clone https://github.com/LuanVictorGit/OCClaude.git
cd OCClaude
npm install
cp .env.example .env
# edite .env com sua URL e chave
npm start
```

Desenvolvimento com reload automático:

```bash
npm run dev
```

## Configuração

Todas as opções vêm do `.env` (ou variáveis de ambiente). Veja `.env.example` para referência completa.

| Variável | Padrão | Descrição |
|---|---|---|
| `PORT` | `20128` | Porta do proxy local |
| `HOST` | `127.0.0.1` | Host do proxy |
| `UPSTREAM_TYPE` | `anthropic` | `anthropic` \| `openai` \| `opencode` (`opencode` é alias de `openai`) |
| `UPSTREAM_BASE_URL` | `https://api.anthropic.com` | URL base do upstream |
| `UPSTREAM_API_KEY` | _(vazio)_ | Chave do upstream. Para Anthropic use `x-api-key`, para OpenAI use Bearer |
| `DEFAULT_MODEL` | `claude-sonnet-4-5` | Modelo usado quando o Claude não envia `model` |
| `MODEL_MAP` | `{}` | JSON que mapeia nomes do Claude para IDs do upstream, ex: `{"haiku":"opencode/claude-haiku-4-5"}` |
| `REQUEST_TIMEOUT_MS` | `120000` | Timeout por requisição |
| `AUTH_TOKEN` | _(vazio)_ | Se definido, valida `Authorization: Bearer` / `x-api-key` do Claude CLI |
| `LOG_LEVEL` | `info` | `debug` \| `info` \| `warn` \| `error` |

Exemplo `.env` para usar modelos `opencode/*` via endpoint OpenAI-compatível:

```env
PORT=20128
UPSTREAM_TYPE=openai
UPSTREAM_BASE_URL=https://api.opencode.ai
UPSTREAM_API_KEY=sk-sua-chave-opencode
DEFAULT_MODEL=opencode/claude-sonnet-4-5
MODEL_MAP={"sonnet":"opencode/claude-sonnet-4-5","haiku":"opencode/claude-haiku-4-5","opus":"opencode/claude-opus-4-5"}
```

Exemplo para Anthropic direto (ou DeepSeek com endpoint Anthropic):

```env
UPSTREAM_TYPE=anthropic
UPSTREAM_BASE_URL=https://api.deepseek.com/anthropic
UPSTREAM_API_KEY=sk-deepseek
DEFAULT_MODEL=deepseek-v4-pro
MODEL_MAP={"sonnet":"deepseek-v4-pro","haiku":"deepseek-v4-pro"}
```

## Como iniciar o proxy

```bash
npm start
# ou
node src/index.js
```

Saída esperada:

```
[INFO] OCClaude proxy ouvindo em http://127.0.0.1:20128
[INFO] Upstream: anthropic @ https://api.anthropic.com
[INFO] Modelo padrão: claude-sonnet-4-5
```

Endpoints expostos:

- `GET /` e `GET /health` — healthcheck
- `POST /v1/messages` — Anthropic Messages (principal, usado pelo Claude CLI, com e sem streaming)
- `POST /v1/messages/count_tokens` — estimativa de tokens
- `GET /v1/models` — lista modelos (útil para debug)
- `POST /v1/chat/completions` — compatibilidade OpenAI (quando `UPSTREAM_TYPE=openai`)

## Como configurar o Claude CLI

Edite o `settings.json` do Claude CLI:

**Windows:** `%USERPROFILE%\.claude\settings.json`
**macOS/Linux:** `~/.claude/settings.json`

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://localhost:20128",
    "ANTHROPIC_AUTH_TOKEN": "qualquer-valor-ou-o-seu-AUTH_TOKEN",
    "ANTHROPIC_MODEL": "sonnet",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "haiku",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "sonnet",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "opus"
  }
}
```

Para usar um modelo específico por sessão:

```bash
claude --model sonnet
```

Se você configurou `MODEL_MAP`, o alias `sonnet` será traduzido para o ID real do upstream automaticamente.

> Se definiu `AUTH_TOKEN` no `.env`, o valor de `ANTHROPIC_AUTH_TOKEN` deve ser idêntico.

Teste rápido sem Claude CLI:

```bash
curl http://localhost:20128/v1/messages \
  -H "Content-Type: application/json" \
  -H "x-api-key: test" \
  -d '{"model":"sonnet","max_tokens":50,"messages":[{"role":"user","content":"Diga olá em português"}]}'
```

Streaming:

```bash
curl -N http://localhost:20128/v1/messages \
  -H "Content-Type: application/json" \
  -H "x-api-key: test" \
  -d '{"model":"sonnet","stream":true,"max_tokens":100,"messages":[{"role":"user","content":"Conte até 5"}]}'
```

## Como configurar modelos

O mapeamento ocorre em `MODEL_MAP` (JSON). Exemplos:

```json
{
  "claude-sonnet-4-5": "opencode/claude-sonnet-4-5",
  "claude-haiku-4-5": "opencode/claude-haiku-4-5",
  "sonnet": "gpt-4o",
  "opus": "claude-opus-4-5"
}
```

Defina no `.env`:

```env
MODEL_MAP={"sonnet":"opencode/claude-sonnet-4-5","haiku":"opencode/claude-haiku-4-5"}
```

Se um modelo solicitado não estiver no mapa, ele é encaminhado como está. Se nenhum modelo for enviado, usa `DEFAULT_MODEL`.

## Variáveis de ambiente — referência completa

Veja `.env.example`. Todas podem ser sobrescritas por variáveis de ambiente do sistema, que têm precedência sobre o arquivo `.env`.

## Solução de problemas

**Porta em uso (`EADDRINUSE`)**
- Mude `PORT` no `.env` ou finalize o processo que ocupa a porta. Verifique com `netstat -ano | findstr 20128` (Windows) ou `lsof -i :20128` (macOS/Linux).

**`401 Unauthorized` / `invalid token`**
- Se `AUTH_TOKEN` está definido, `ANTHROPIC_AUTH_TOKEN` no `settings.json` deve ser igual. Deixe `AUTH_TOKEN` vazio para desabilitar a validação local.

**`Upstream erro 401/403`**
- Verifique `UPSTREAM_API_KEY` e `UPSTREAM_BASE_URL`. Teste com `curl` direto no upstream para confirmar credenciais.

**`Timeout no upstream` (504)**
- Aumente `REQUEST_TIMEOUT_MS`. Modelos grandes podem demorar na primeira resposta em streaming.

**`Modelo não encontrado`**
- Verifique `MODEL_MAP` e `DEFAULT_MODEL`. Use `GET http://localhost:20128/v1/models` para ver aliases configurados e teste com modelo direto do upstream.

**Streaming não funciona**
- Certifique-se de que o upstream suporta `stream:true`. Para `UPSTREAM_TYPE=anthropic`, o mesmo `stream` do Claude é repassado. Para `openai`, a tradução SSE é feita automaticamente. Verifique se nenhum proxy intermediário está buferizando SSE.

**Claude CLI ignora `ANTHROPIC_BASE_URL`**
- Reinicie o terminal após editar `settings.json`. Verifique que o arquivo é JSON válido e que o proxy está rodando em `http://localhost:20128/health`.

## Desenvolvimento

```bash
npm install
npm test          # testes com node:test
npm run dev       # watch mode
npm start         # produção local
```

Estrutura:

```
occlaude/
├── src/
│   ├── config/        # carregamento de env e MODEL_MAP
│   ├── server/        # HTTP server, roteamento, SSE
│   ├── providers/     # anthropic (pass-through) e openai/opencode (tradução)
│   ├── adapters/      # anthropic↔openai (mensagens, ferramentas, streaming)
│   ├── utils/         # logger, sse helpers
│   └── index.js       # entrypoint
├── test/
├── .env.example
└── package.json
```

## Como contribuir

1. Fork e crie uma branch: `git checkout -b feat/minha-feature`
2. Implemente com testes quando possível (`npm test`)
3. Mantenha commits semânticos: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`
4. Atualize `README.md` e `CLAUDE.md` se mudar comportamento público
5. Garanta que `npm test` passa e não há segredos no diff (`git diff`)
6. Abra um Pull Request

## Licença

MIT — veja [LICENSE](./LICENSE).
