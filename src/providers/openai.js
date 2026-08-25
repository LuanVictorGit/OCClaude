import { anthropicToOpenAI } from "../adapters/anthropic-to-openai.js";
import { openAIToAnthropic, createOpenAIToAnthropicStreamTranslator } from "../adapters/openai-to-anthropic.js";
import { anthropicToResponses } from "../adapters/anthropic-to-responses.js";
import { responsesToAnthropic, createResponsesToAnthropicStreamTranslator } from "../adapters/responses-to-anthropic.js";
import { ProviderError } from "./base.js";
import { formatSSE } from "../utils/sse.js";
import { stripOpencodePrefix, getZenEndpoint, isAnthropicModel, isResponsesModel } from "../utils/model-router.js";

function openAIHeaders(config) {
  const headers = { "Content-Type": "application/json" };
  if (config.upstream.apiKey) headers["Authorization"] = `Bearer ${config.upstream.apiKey}`;
  // Headers recomendados pelo Zen (opcional, mas ajuda no tracking)
  headers["HTTP-Referer"] = "https://opencode.ai/";
  headers["X-Title"] = "occlaude";
  // Alguns gateways checam x-opencode-client
  // headers["x-opencode-client"] = "occlaude";
  return headers;
}

function anthropicHeaders(config) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "anthropic-version": "2023-06-01",
  };
  if (config.upstream.apiKey) headers["x-api-key"] = config.upstream.apiKey;
  return headers;
}

async function handleChatCompletions(anthropicReq, config, opts, url, strippedModel) {
  const { signal, res } = opts;
  const isStream = Boolean(anthropicReq.stream);

  const openAIReq = anthropicToOpenAI(anthropicReq);
  openAIReq.model = strippedModel;

  const headers = openAIHeaders(config);

  let upstreamRes;
  try {
    upstreamRes = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(openAIReq),
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw new ProviderError("Upstream timeout", 504);
    throw new ProviderError(`Falha ao conectar no upstream OpenAI: ${err.message}`, 502);
  }

  // Verificação de erro HTTP
  if (!upstreamRes.ok) {
    const text = await upstreamRes.text();
    let details;
    try {
      details = JSON.parse(text);
    } catch {
      details = text;
    }
    const msg = details?.error?.message || details?.message || (typeof details === "string" ? details : "");
    const fullMsg = msg ? `Upstream erro ${upstreamRes.status}: ${msg}` : `Upstream erro ${upstreamRes.status}`;
    // Dica para 401/404 comuns no Zen
    let hint = "";
    if (upstreamRes.status === 401) hint = " — verifique UPSTREAM_API_KEY (https://opencode.ai/auth)";
    if (upstreamRes.status === 404 && typeof details === "string" && details.includes("Not Found")) hint = ` — URL ou modelo não encontrado. URL tentada: ${url} — verifique se o modelo "${strippedModel}" existe em https://opencode.ai/zen/v1/models`;
    throw new ProviderError(fullMsg + hint, upstreamRes.status, details);
  }

  // Verificação de corpo inesperado mesmo com 200 (ex: "Not Found" texto com 200)
  const contentType = upstreamRes.headers.get("content-type") || "";
  if (!isStream) {
    const text = await upstreamRes.text();
    // Detectar "Not Found" com 200 ou HTML
    if (contentType.includes("text/plain") && text.trim() === "Not Found") {
      throw new ProviderError(
        `Upstream retornou "Not Found" (200) — URL ou modelo incorreto. URL: ${url} Modelo: ${strippedModel}. Verifique se o modelo existe e se UPSTREAM_BASE_URL está correto (deve ser https://opencode.ai/zen/v1)`,
        404,
        text
      );
    }
    if (contentType.includes("text/html") && text.includes("<!DOCTYPE")) {
      throw new ProviderError(`Upstream retornou HTML (404) — URL incorreta: ${url}`, 404, text.slice(0, 500));
    }
    let openAIRes;
    try {
      openAIRes = JSON.parse(text);
    } catch (e) {
      throw new ProviderError(`Resposta inválida do upstream (esperava JSON): ${text.slice(0, 200)}`, 502, text);
    }
    const anthropicRes = openAIToAnthropic(openAIRes, anthropicReq.model);
    return { type: "json", status: 200, body: anthropicRes };
  }

  // Streaming
  const ct = upstreamRes.headers.get("content-type") || "";
  if (ct.includes("text/plain") && !ct.includes("text/event-stream")) {
    // Pode ter retornado erro como texto mesmo em stream
    const t = await upstreamRes.text();
    if (t.includes("Not Found") || t.includes("<!DOCTYPE")) {
      throw new ProviderError(`Upstream erro em streaming: ${t.slice(0, 300)} — URL: ${url}`, 502, t);
    }
  }

  if (!upstreamRes.body) throw new ProviderError("Upstream sem body em streaming", 502);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const translator = createOpenAIToAnthropicStreamTranslator(anthropicReq.model);
  const reader = upstreamRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (!trimmed.startsWith("data:")) continue;
        const data = trimmed.slice(5).trim();
        if (data === "[DONE]") {
          for (const evt of translator.flush()) {
            res.write(formatSSE(evt.event, evt.data));
          }
          res.end();
          return { type: "stream", handled: true };
        }
        try {
          const chunk = JSON.parse(data);
          for (const evt of translator.translateChunk(chunk)) {
            res.write(formatSSE(evt.event, evt.data));
          }
        } catch (e) {
          // ignorar chunk malformado, mas logar se for erro JSON com mensagem
          if (data.includes("error") || data.includes("Not Found")) {
            // tentar extrair erro
            try {
              const errObj = JSON.parse(data);
              if (errObj.error) throw new ProviderError(`Upstream erro: ${errObj.error.message || JSON.stringify(errObj.error)}`, 502, errObj);
            } catch {}
          }
        }
      }
      if (signal.aborted) {
        try { reader.cancel(); } catch {}
        break;
      }
    }
    if (buffer.trim().startsWith("data:")) {
      const data = buffer.trim().slice(5).trim();
      if (data && data !== "[DONE]") {
        try {
          const chunk = JSON.parse(data);
          for (const evt of translator.translateChunk(chunk)) {
            res.write(formatSSE(evt.event, evt.data));
          }
        } catch {}
      }
    }
    for (const evt of translator.flush()) {
      res.write(formatSSE(evt.event, evt.data));
    }
    try { res.end(); } catch {}
  } catch (err) {
    try { res.end(); } catch {}
    throw err;
  }

  return { type: "stream", handled: true };
}

async function handleResponses(anthropicReq, config, opts, url, strippedModel) {
  const { signal, res } = opts;
  const isStream = Boolean(anthropicReq.stream);

  const responsesReq = anthropicToResponses(anthropicReq);
  responsesReq.model = strippedModel;

  const headers = openAIHeaders(config);

  let upstreamRes;
  try {
    upstreamRes = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(responsesReq),
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw new ProviderError("Upstream timeout", 504);
    throw new ProviderError(`Falha ao conectar no upstream Responses: ${err.message}`, 502);
  }

  if (!upstreamRes.ok) {
    const text = await upstreamRes.text();
    let details;
    try {
      details = JSON.parse(text);
    } catch {
      details = text;
    }
    const msg = details?.error?.message || details?.message || (typeof details === "string" ? details : "");
    const fullMsg = msg ? `Upstream erro ${upstreamRes.status}: ${msg}` : `Upstream erro ${upstreamRes.status}`;
    let hint = "";
    if (upstreamRes.status === 401) hint = " — verifique UPSTREAM_API_KEY em https://opencode.ai/auth";
    if (upstreamRes.status === 404) hint = ` — modelo "${strippedModel}" não encontrado. Verifique em https://opencode.ai/zen/v1/models`;
    throw new ProviderError(fullMsg + hint, upstreamRes.status, details);
  }

  if (!isStream) {
    const text = await upstreamRes.text();
    const ct = upstreamRes.headers.get("content-type") || "";
    if (ct.includes("text/html") && text.includes("<!DOCTYPE")) {
      throw new ProviderError(`Upstream retornou HTML — URL incorreta: ${url}`, 502, text.slice(0, 500));
    }
    let responsesRes;
    try {
      responsesRes = JSON.parse(text);
    } catch (e) {
      throw new ProviderError(`Resposta inválida do upstream Responses (esperava JSON): ${text.slice(0, 300)}`, 502, text);
    }
    const anthropicRes = responsesToAnthropic(responsesRes, anthropicReq.model);
    return { type: "json", status: 200, body: anthropicRes };
  }

  // Streaming Responses -> Anthropic
  if (!upstreamRes.body) throw new ProviderError("Upstream sem body em streaming (responses)", 502);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const translator = createResponsesToAnthropicStreamTranslator(anthropicReq.model);
  const reader = upstreamRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        // Responses SSE pode vir como "data: {...}" ou "event: ...\ndata: ..."
        // O Zen usa formato OpenAI: "data: {...}"
        if (!trimmed.startsWith("data:")) {
          // pode ser "event: response.output_text.delta" seguido de data na próxima linha
          // nosso split já separou linhas, então ignoramos linhas de event
          continue;
        }
        const data = trimmed.slice(5).trim();
        if (data === "[DONE]") {
          for (const evt of translator.flush()) {
            res.write(formatSSE(evt.event, evt.data));
          }
          res.end();
          return { type: "stream", handled: true };
        }
        try {
          const eventObj = JSON.parse(data);
          for (const evt of translator.translateEvent(eventObj)) {
            res.write(formatSSE(evt.event, evt.data));
          }
        } catch (e) {
          // Tentar detectar erro no payload
          if (data.includes('"error"')) {
            try {
              const errObj = JSON.parse(data);
              if (errObj.error) {
                // Se já enviamos headers, precisamos encerrar com erro
                // Mas como já começamos SSE, vamos apenas logar e continuar
              }
            } catch {}
          }
        }
      }
      if (signal.aborted) {
        try { reader.cancel(); } catch {}
        break;
      }
    }
    // Flush final
    if (buffer.trim().startsWith("data:")) {
      const data = buffer.trim().slice(5).trim();
      if (data && data !== "[DONE]") {
        try {
          const eventObj = JSON.parse(data);
          for (const evt of translator.translateEvent(eventObj)) {
            res.write(formatSSE(evt.event, evt.data));
          }
        } catch {}
      }
    }
    for (const evt of translator.flush()) {
      res.write(formatSSE(evt.event, evt.data));
    }
    try { res.end(); } catch {}
  } catch (err) {
    try { res.end(); } catch {}
    throw err;
  }

  return { type: "stream", handled: true };
}

async function handleAnthropicViaZen(anthropicReq, config, opts, url) {
  const { signal, res } = opts;
  const isStream = Boolean(anthropicReq.stream);

  // Para Zen anthropic, o modelo também deve ser sem prefixo
  const body = JSON.stringify(anthropicReq);

  let upstreamRes;
  try {
    upstreamRes = await fetch(url, {
      method: "POST",
      headers: anthropicHeaders(config),
      body,
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw new ProviderError("Upstream timeout", 504);
    throw new ProviderError(`Falha ao conectar no upstream Anthropic: ${err.message}`, 502);
  }

  if (!isStream) {
    if (!upstreamRes.ok) {
      const text = await upstreamRes.text();
      let details;
      try { details = JSON.parse(text); } catch { details = text; }
      const msg = details?.error?.message || details?.message || text;
      throw new ProviderError(`Upstream erro ${upstreamRes.status}: ${msg}`, upstreamRes.status, details);
    }
    const data = await upstreamRes.json();
    return { type: "json", status: 200, body: data };
  }

  // Streaming pass-through
  if (!upstreamRes.ok) {
    const text = await upstreamRes.text();
    let details;
    try { details = JSON.parse(text); } catch { details = text; }
    throw new ProviderError(`Upstream erro ${upstreamRes.status}`, upstreamRes.status, details);
  }
  if (!upstreamRes.body) throw new ProviderError("Upstream sem body em streaming", 502);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const reader = upstreamRes.body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (signal.aborted) { try { await reader.cancel(); } catch {} break; }
      res.write(decoder.decode(value, { stream: true }));
    }
  } catch (e) {
    // log já no caller
  } finally {
    try { res.end(); } catch {}
  }
  return { type: "stream", handled: true };
}

export async function handleOpenAIProvider(anthropicReq, config, opts = {}) {
  const originalModel = anthropicReq.model;
  const strippedModel = stripOpencodePrefix(originalModel);

  // Determinar endpoint correto quando tipo é opencode ou quando modelo é conhecido do Zen
  let endpoint;
  if (config.upstream.type === "opencode") {
    endpoint = getZenEndpoint(originalModel, config.upstream.baseUrl);
  } else if (config.upstream.type === "openai" && (isResponsesModel(originalModel) || isAnthropicModel(originalModel))) {
    // Mesmo com openai genérico, se for modelo do Zen, usar roteamento inteligente
    // Mas se baseUrl não for zen (ex: api.openai.com), manter comportamento antigo para não quebrar
    const isZenBase = config.upstream.baseUrl.includes("opencode.ai");
    if (isZenBase) endpoint = getZenEndpoint(originalModel, config.upstream.baseUrl);
    else {
      // Fallback: manter chat completions para openai genérico
      const base = config.upstream.baseUrl.replace(/\/+$/, "");
      const isV1 = base.endsWith("/v1");
      endpoint = { url: isV1 ? `${base}/chat/completions` : `${base}/v1/chat/completions`, api: "chat" };
    }
  } else {
    // Tipo openai genérico sem roteamento zen
    const base = config.upstream.baseUrl.replace(/\/+$/, "");
    const isV1 = base.endsWith("/v1");
    endpoint = { url: isV1 ? `${base}/chat/completions` : `${base}/v1/chat/completions`, api: "chat" };
  }

  // Atualizar modelo no request para stripped (upstream espera sem prefixo)
  const reqCopy = { ...anthropicReq, model: strippedModel };

  if (endpoint.api === "anthropic") {
    return handleAnthropicViaZen(reqCopy, config, opts, endpoint.url);
  }
  if (endpoint.api === "responses") {
    return handleResponses(reqCopy, config, opts, endpoint.url, strippedModel);
  }
  return handleChatCompletions(reqCopy, config, opts, endpoint.url, strippedModel);
}
