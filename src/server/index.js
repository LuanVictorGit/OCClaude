import http from "node:http";
import { config as defaultConfig, resolveModel } from "../config/index.js";
import { logger, setLogLevel } from "../utils/logger.js";
import { sseHeaders, formatSSE } from "../utils/sse.js";
import { handleAnthropicProvider, forwardAnthropic } from "../providers/anthropic.js";
import { handleOpenAIProvider } from "../providers/openai.js";

const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10MB

function jsonResponse(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), ...extraHeaders });
  res.end(body);
}

function errorResponse(res, status, message, details) {
  const body = { type: "error", error: { type: status >= 500 ? "api_error" : "invalid_request_error", message } };
  if (details) body.error.details = details;
  jsonResponse(res, status, body);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key, anthropic-version, x-stainless-*",
    "Access-Control-Max-Age": "86400",
  };
}

function getAuthToken(req) {
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  if (req.headers["x-api-key"]) return String(req.headers["x-api-key"]).trim();
  if (req.headers["x-stainless-api-key"]) return String(req.headers["x-stainless-api-key"]).trim();
  return "";
}

export function createServer(customConfig) {
  const cfg = customConfig || defaultConfig;
  setLogLevel(cfg.logLevel);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    // CORS preflight
    if (method === "OPTIONS") {
      res.writeHead(204, { ...corsHeaders(req), "Content-Length": "0" });
      res.end();
      return;
    }

    // Health
    if (method === "GET" && (pathname === "/" || pathname === "/health")) {
      jsonResponse(res, 200, { status: "ok", name: "occlaude", version: "0.1.0", upstream: cfg.upstream.type, port: cfg.port });
      return;
    }

    if (method === "GET" && pathname === "/v1/models") {
      // Retornar lista mínima compatível com OpenAI/Anthropic clients
      jsonResponse(res, 200, {
        object: "list",
        data: [
          { id: cfg.defaultModel, object: "model", created: Math.floor(Date.now() / 1000), owned_by: "occlaude" },
          ...Object.entries(cfg.modelMap).map(([alias, target]) => ({
            id: alias,
            object: "model",
            created: Math.floor(Date.now() / 1000),
            owned_by: "occlaude",
            target,
          })),
        ],
      });
      return;
    }

    // count_tokens - Claude Code usa para estimar tokens
    if (method === "POST" && pathname === "/v1/messages/count_tokens") {
      try {
        const body = await parseBody(req);
        // Estimativa simples: 4 chars ~ 1 token + margem
        const text = JSON.stringify(body.messages || "") + JSON.stringify(body.system || "");
        const estimate = Math.ceil(text.length / 4);
        jsonResponse(res, 200, { input_tokens: estimate });
      } catch (err) {
        errorResponse(res, err.status || 400, err.message);
      }
      return;
    }

    // Anthropic messages (principal para Claude CLI)
    if (method === "POST" && (pathname === "/v1/messages" || pathname === "/v1/messages/" )) {
      let body;
      try {
        body = await parseBody(req);
      } catch (err) {
        errorResponse(res, err.status || 400, err.message);
        return;
      }

      // Auth opcional
      if (cfg.authToken) {
        const token = getAuthToken(req);
        if (token !== cfg.authToken) {
          errorResponse(res, 401, "Unauthorized: invalid token");
          return;
        }
      }

      // Resolver modelo
      const requestedModel = body.model || cfg.defaultModel;
      const resolved = resolveModel(requestedModel, cfg);
      body.model = resolved;

      if (!body.max_tokens) body.max_tokens = 4096;

      const isStream = Boolean(body.stream);
      logger.info(`${isStream ? "STREAM" : "REQ"} ${requestedModel} -> ${resolved} via ${cfg.upstream.type}`, {
        stream: isStream,
        hasTools: Boolean(body.tools?.length),
      });

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), cfg.requestTimeoutMs);
      req.on("close", () => controller.abort());

      try {
        if (cfg.upstream.type === "openai" || cfg.upstream.type === "opencode") {
          const result = await handleOpenAIProvider(body, cfg, { signal: controller.signal, res });
          if (result.type === "json") {
            jsonResponse(res, result.status, result.body);
          }
          // se streaming, já foi escrito diretamente em res
          return;
        }

        // anthropic (default) - encaminhamento direto com suporte a streaming pass-through
        if (isStream) {
          const upstreamRes = await forwardAnthropic({ anthropicReq: body, config: cfg, signal: controller.signal, isStream: true });

          if (!upstreamRes.ok) {
            const text = await upstreamRes.text();
            let details;
            try { details = JSON.parse(text); } catch { details = text; }
            const msg = details?.error?.message || details?.message || `Upstream error ${upstreamRes.status}`;
            errorResponse(res, upstreamRes.status, msg, details);
            return;
          }

          if (!upstreamRes.body) {
            errorResponse(res, 502, "Upstream sem body em streaming");
            return;
          }

          res.writeHead(200, sseHeaders());
          const reader = upstreamRes.body.getReader();
          const decoder = new TextDecoder();
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              if (controller.signal.aborted) {
                try { await reader.cancel(); } catch {}
                break;
              }
              // Repassar bytes diretamente
              res.write(decoder.decode(value, { stream: true }));
            }
          } catch (e) {
            logger.error("Erro no streaming pass-through", { error: e.message });
          } finally {
            try { res.end(); } catch {}
          }
          return;
        } else {
          const upstreamRes = await handleAnthropicProvider(body, cfg, { signal: controller.signal });
          if (!upstreamRes.ok) {
            const text = await upstreamRes.text();
            let details;
            try { details = JSON.parse(text); } catch { details = text; }
            const msg = details?.error?.message || details?.message || `Upstream error ${upstreamRes.status}`;
            // Mapear formato Anthropic de erro
            const status = upstreamRes.status;
            errorResponse(res, status, msg, details);
            return;
          }
          const data = await upstreamRes.json();
          jsonResponse(res, 200, data);
          return;
        }
      } catch (err) {
        if (err.name === "AbortError" || controller.signal.aborted) {
          if (!res.writableEnded) errorResponse(res, 504, "Timeout no upstream");
          return;
        }
        const status = err.status || 500;
        logger.error("Erro ao processar /v1/messages", { error: err.message, details: err.details });
        if (!res.writableEnded) errorResponse(res, status, err.message, err.details);
        return;
      } finally {
        clearTimeout(timeout);
      }
    }

    // OpenAI chat completions (para compatibilidade com outras ferramentas)
    if (method === "POST" && (pathname === "/v1/chat/completions" || pathname === "/v1/chat/completions/")) {
      let body;
      try { body = await parseBody(req); } catch (err) { errorResponse(res, err.status || 400, err.message); return; }

      if (cfg.authToken) {
        const token = getAuthToken(req);
        if (token !== cfg.authToken) { errorResponse(res, 401, "Unauthorized"); return; }
      }

      const requestedModel = body.model || cfg.defaultModel;
      const resolved = resolveModel(requestedModel, cfg);
      body.model = resolved;
      const isStream = Boolean(body.stream);

      // Se upstream é anthropic, precisamos traduzir OpenAI -> Anthropic e vice-versa?
      // Para MVP, se upstream anthropic e endpoint é chat/completions, ainda suportamos:
      // traduzir request OpenAI -> Anthropic, enviar, traduzir volta
      // Mas para simplificar, se upstream type anthropic, tratamos como proxy pass-through para OpenAI-like upstream?
      // Vamos implementar tradução simples: se upstream anthropic, converter.

      logger.info(`OpenAI REQ ${requestedModel} -> ${resolved} stream=${isStream}`);

      // Para evitar complexidade dupla, vamos exigir que /v1/chat/completions só funciona bem com upstream openai/opencode
      // Se upstream anthropic, retornar erro explicativo
      if (cfg.upstream.type === "anthropic") {
        errorResponse(res, 400, "Endpoint /v1/chat/completions não suportado com UPSTREAM_TYPE=anthropic. Use /v1/messages ou configure UPSTREAM_TYPE=openai");
        return;
      }

      // OpenAI upstream: repassar direto
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), cfg.requestTimeoutMs);
      req.on("close", () => controller.abort());
      try {
        const url = `${cfg.upstream.baseUrl.replace(/\/+$/, "")}/v1/chat/completions`;
        const headers = { "Content-Type": "application/json" };
        if (cfg.upstream.apiKey) headers["Authorization"] = `Bearer ${cfg.upstream.apiKey}`;
        const upstreamRes = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
        if (isStream) {
          if (!upstreamRes.ok) {
            const text = await upstreamRes.text();
            errorResponse(res, upstreamRes.status, text);
            return;
          }
          res.writeHead(200, sseHeaders());
          const reader = upstreamRes.body.getReader();
          const decoder = new TextDecoder();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            res.write(decoder.decode(value, { stream: true }));
          }
          res.end();
          return;
        }
        const data = await upstreamRes.text();
        res.writeHead(upstreamRes.status, { "Content-Type": upstreamRes.headers.get("content-type") || "application/json" });
        res.end(data);
      } catch (err) {
        errorResponse(res, err.status || 500, err.message);
      } finally {
        clearTimeout(timeout);
      }
      return;
    }

    // Gemini proxy stub? Retornar 404 claro
    if (pathname.startsWith("/v1beta/")) {
      errorResponse(res, 404, "Gemini API não implementado neste proxy. Use /v1/messages ou /v1/chat/completions");
      return;
    }

    // 404
    jsonResponse(res, 404, { type: "error", error: { type: "not_found", message: `Rota não encontrada: ${method} ${pathname}` } });
  });

  return server;
}

export function startServer(customConfig) {
  const cfg = customConfig || defaultConfig;
  setLogLevel(cfg.logLevel);
  const server = createServer(cfg);
  return new Promise((resolve, reject) => {
    server.listen(cfg.port, cfg.host, () => {
      logger.info(`OCClaude proxy ouvindo em http://${cfg.host}:${cfg.port}`);
      logger.info(`Upstream: ${cfg.upstream.type} @ ${cfg.upstream.baseUrl}`);
      logger.info(`Modelo padrão: ${cfg.defaultModel}`);
      if (Object.keys(cfg.modelMap).length) logger.info(`Mapeamentos: ${JSON.stringify(cfg.modelMap)}`);
      resolve(server);
    });
    server.on("error", (err) => {
      if (err.code === "EADDRINUSE") logger.error(`Porta ${cfg.port} já em uso`);
      reject(err);
    });
  });
}
