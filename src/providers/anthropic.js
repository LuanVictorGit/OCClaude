import { ProviderError } from "./base.js";

export async function forwardAnthropic({ anthropicReq, config, signal, isStream = false }) {
  const clean = (config.upstream.baseUrl || "").replace(/\/+$/, "");
  const url = clean.endsWith("/v1") ? `${clean}/messages` : `${clean}/v1/messages`;
  const headers = {
    "Content-Type": "application/json",
    Accept: isStream ? "text/event-stream" : "application/json",
    "anthropic-version": "2023-06-01",
  };

  // Auth: prefer upstream key, fallback to x-api-key passthrough já validado
  if (config.upstream.apiKey) {
    headers["x-api-key"] = config.upstream.apiKey;
  }

  // Headers específicos se upstream for Anthropic oficial: precisa de x-api-key
  // Para provedores compatíveis (DeepSeek anthropic, etc), também usa x-api-key

  const body = JSON.stringify(anthropicReq);

  let upstreamRes;
  try {
    upstreamRes = await fetch(url, {
      method: "POST",
      headers,
      body,
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw new ProviderError("Upstream timeout", 504);
    throw new ProviderError(`Falha ao conectar no upstream: ${err.message}`, 502);
  }

  return upstreamRes;
}

export async function handleAnthropicProvider(anthropicReq, config, opts = {}) {
  const { signal } = opts;
  const isStream = Boolean(anthropicReq.stream);

  // Encaminhar diretamente (mesmo formato)
  const upstreamRes = await forwardAnthropic({ anthropicReq, config, signal, isStream });

  return upstreamRes;
}
