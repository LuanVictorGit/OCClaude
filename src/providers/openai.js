import { anthropicToOpenAI } from "../adapters/anthropic-to-openai.js";
import { openAIToAnthropic, createOpenAIToAnthropicStreamTranslator } from "../adapters/openai-to-anthropic.js";
import { ProviderError } from "./base.js";
import { formatSSE } from "../utils/sse.js";

function openAIHeaders(config) {
  const headers = { "Content-Type": "application/json" };
  if (config.upstream.apiKey) headers["Authorization"] = `Bearer ${config.upstream.apiKey}`;
  return headers;
}

function openAIBaseUrl(config) {
  // Se baseUrl já termina com /v1, não duplicar
  const base = config.upstream.baseUrl;
  if (base.endsWith("/v1")) return base;
  if (base.includes("/v1/")) return base;
  // Para opencode type, pode ser https://... sem /v1 -> adicionar
  return `${base}/v1`;
}

export async function handleOpenAIProvider(anthropicReq, config, opts = {}) {
  const { signal, res } = opts;
  const isStream = Boolean(anthropicReq.stream);

  const openAIReq = anthropicToOpenAI(anthropicReq);
  // Override model já resolvido
  openAIReq.model = anthropicReq.model;

  const url = `${openAIBaseUrl(config)}/chat/completions`;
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

  if (!isStream) {
    if (!upstreamRes.ok) {
      const text = await upstreamRes.text();
      let details;
      try {
        details = JSON.parse(text);
      } catch {
        details = text;
      }
      throw new ProviderError(`Upstream erro ${upstreamRes.status}`, upstreamRes.status, details);
    }
    const openAIRes = await upstreamRes.json();
    const anthropicRes = openAIToAnthropic(openAIRes, anthropicReq.model);
    return { type: "json", status: 200, body: anthropicRes };
  }

  // Streaming: traduzir SSE OpenAI -> SSE Anthropic
  if (!upstreamRes.ok) {
    const text = await upstreamRes.text();
    let details;
    try {
      details = JSON.parse(text);
    } catch {
      details = text;
    }
    throw new ProviderError(`Upstream erro ${upstreamRes.status}`, upstreamRes.status, details);
  }

  if (!upstreamRes.body) throw new ProviderError("Upstream sem body em streaming", 502);

  // Configurar resposta SSE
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
          // ignorar chunk malformado
        }
      }
      // Detectar abort do cliente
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
          const chunk = JSON.parse(data);
          for (const evt of translator.translateChunk(chunk)) {
            res.write(formatSSE(evt.event, evt.data));
          }
        } catch {}
      }
    }
    // Se upstream terminou sem finish_reason, flush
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
