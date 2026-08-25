# CLAUDE.md — Guia para IAs/agentes que trabalham no OCClaude

## Objetivo do projeto

OCClaude é um proxy local em Node.js que permite ao **Claude CLI** usar modelos disponíveis no **OpenCode** (ou qualquer provedor OpenAI/Anthropic compatível). Fluxo:

```
Claude CLI → OCClaude (http://localhost:20128) → OpenCode/OpenAI/Anthropic → Modelo
```

O proxy recebe `POST /v1/messages` no formato Anthropic, resolve o modelo via `MODEL_MAP`, encaminha para o upstream (com tradução quando necessário) e devolve a resposta no formato esperado pelo Claude CLI, suportando streaming SSE.

Projeto deve permanecer simples, modular, com poucas dependências e fácil de instalar.

## Arquitetura

- **Server** (`src/server/index.js`): `http.createServer` puro (sem Express). Roteamento manual, body limitado a 10MB, CORS, health, `count_tokens`, `GET /v1/models`, `POST /v1/messages` e `POST /v1/chat/completions`.
- **Config** (`src/config/index.js`): carrega `.env` via `dotenv`, defaults, `MODEL_MAP` como JSON, normaliza `UPSTREAM_TYPE` para `anthropic|openai|opencode`.
- **Providers** (`src/providers/`):
  - `anthropic.js`: pass-through direto para `POST {baseUrl}/v1/messages`. Streaming repassado byte-a-byte.
  - `openai.js`: traduz Anthropic → OpenAI na ida (`anthropic-to-openai.js`) e OpenAI → Anthropic na volta (`openai-to-anthropic.js`). Streaming traduz SSE OpenAI (`data: {choices:[{delta}]}`) para SSE Anthropic (`message_start`, `content_block_*`, `message_delta`, `message_stop`). `opencode` é alias de `openai`.
- **Adapters** (`src/adapters/`):
  - `anthropic-to-openai.js`: system, messages, `tool_use`/`tool_result`, `tools`/`tool_choice`, `temperature`, `top_p`, `max_tokens`, `stop_sequences`. `top_k` é ignorado (OpenAI não suporta).
  - `openai-to-anthropic.js`: `content`, `tool_calls`→`tool_use`, usage mapping, `finish_reason` mapping, streaming state machine com `finished` flag para evitar duplicar `message_stop`.
- **Utils** (`src/utils/`): `logger.js` (níveis debug/info/warn/error) e `sse.js` (headers e `formatSSE`).

Fluxo de uma requisição `POST /v1/messages`:
1. `parseBody` → valida JSON
2. Auth opcional (`AUTH_TOKEN`)
3. `resolveModel` via `config.modelMap` ou `defaultModel`
4. Garante `max_tokens`
5. Se `stream:false` → chama provider e retorna JSON; se `stream:true` → escreve headers SSE e faz pipe/tradução.

## Estrutura de diretórios

```
occlaude/
├── src/
│   ├── config/index.js
│   ├── server/index.js
│   ├── providers/
│   │   ├── base.js
│   │   ├── anthropic.js
│   │   └── openai.js
│   ├── adapters/
│   │   ├── anthropic-to-openai.js
│   │   └── openai-to-anthropic.js
│   ├── utils/
│   │   ├── logger.js
│   │   └── sse.js
│   └── index.js
├── test/
│   └── server.test.js
├── .env.example
├── .gitignore
├── package.json
├── README.md
├── CLAUDE.md
└── LICENSE
```

Não criar arquivos desnecessários. `type: module`, Node >=18, ESM.

## Como executar

```bash
npm install
cp .env.example .env   # editar UPSTREAM_BASE_URL, UPSTREAM_API_KEY, etc
npm start              # produção
npm run dev            # watch
```

Health: `curl http://localhost:20128/health`

## Como testar

```bash
npm test                          # todos os testes (node:test)
node --test test/server.test.js   # arquivo específico
```

Testes mockam `global.fetch` mas preservam chamadas para `127.0.0.1` (ver `mockUpstream` em `test/server.test.js:5`). Ao adicionar teste de streaming, usar `ReadableStream` para simular SSE do upstream e verificar eventos `message_start`/`content_block_*`/`message_stop`.

Antes de considerar concluído, testar fluxo real com `curl` contra proxy rodando e mock de upstream ou upstream real.

## Como adicionar um novo provider

1. Criar `src/providers/<nome>.js` exportando `handle<Nome>Provider(anthropicReq, config, opts)`.
   - `opts` contém `signal` (AbortSignal) e `res` (ServerResponse) para streaming.
   - Para non-streaming: retornar `{ type: "json", status, body }`.
   - Para streaming: escrever headers SSE em `res`, fazer pipe/tradução, retornar `{ type:"stream", handled:true }`.
2. Reutilizar ou criar adapter em `src/adapters/` se precisar traduzir formatos.
3. Registrar no `src/server/index.js` no bloco `if (cfg.upstream.type === "openai" ...)` — adicionar `else if (cfg.upstream.type === "<nome>")`.
4. Atualizar `validTypes` em `src/config/index.js` e documentar variáveis novas em `.env.example` e `README.md`.
5. Adicionar testes em `test/server.test.js`.

Manter interface minimalista; não quebrar providers existentes.

## Como adicionar um novo adapter

- Colocar em `src/adapters/` com funções puras (sem I/O).
- Para streaming, exportar fábrica de tradutor com estado (como `createOpenAIToAnthropicStreamTranslator`) que exponha `translateChunk(chunk)` (generator) e `flush()` (generator) com flag `finished` para evitar duplicar eventos finais.
- Cobrir com testes unitários (conversão de `tools`, `tool_result`, `system`, `image`, `stop_reason`).

## Regras de desenvolvimento

- Código simples, sem dependências desnecessárias. Hoje só `dotenv`.
- Não inventar endpoints do OpenCode/Anthropic/OpenAI. Verificar docs antes.
- ESM (`import`/`export`), `node --check` deve passar.
- Commits semânticos: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`.
- Antes de cada commit: `git diff`, `npm test`, conferir que não há segredos (`API key`, `.env`, tokens).
- Manter `.gitignore` cobrindo `node_modules/`, `.env`, logs, temp.
- Atualizar `README.md` e este `CLAUDE.md` sempre que arquitetura ou comportamento público mudar.

## Regras de segurança

- Nunca commitar `.env`, chaves, tokens, senhas. Usar `.env.example` com placeholders.
- `AUTH_TOKEN` opcional; quando definido, validar `Authorization: Bearer` e `x-api-key`.
- Limitar body a 10MB, validar JSON, retornar 400/413 apropriado.
- Não logar chaves. Logs mostram apenas modelo e tipo de upstream.
- CORS: refletir `Origin` apenas quando presente, permitir headers necessários.

## Como realizar commits

```bash
git status
git diff
npm test
git add <arquivos>
git commit -m "feat: add novo provider X"
git push
```

Mensagens claras, ex: `feat: add OpenCode proxy server`, `fix: handle streaming responses`, `docs: update Claude CLI configuration`.

## Como manter o README atualizado

Sempre que mudar:
- URL/porta padrão, variáveis de ambiente, endpoints, `MODEL_MAP`, providers, ou instruções do Claude CLI
Atualize as seções correspondentes em `README.md`: Como funciona, Requisitos, Instalação, Configuração (tabela), Como iniciar o proxy, Como configurar o Claude CLI, Como configurar modelos, Variáveis de ambiente, Solução de problemas, Desenvolvimento, Estrutura.

## Como verificar o projeto antes de push

1. `node --check src/**/*.js` (ou `npm run lint`)
2. `npm test` — todos devem passar
3. `git diff` — sem segredos, sem arquivos temporários
4. `git status` — apenas arquivos intencionais
5. Testar proxy localmente: `npm start` + `curl http://localhost:20128/health` e `curl POST /v1/messages` com mock
6. Se mudou docs, revisar `README.md` e `CLAUDE.md`

Sempre que a arquitetura mudar, atualizar este arquivo.
