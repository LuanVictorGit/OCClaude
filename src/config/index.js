import dotenv from "dotenv";

dotenv.config();

function parseModelMap(raw) {
  if (!raw || raw.trim() === "" || raw.trim() === "{}") return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    return {};
  } catch {
    console.warn("[config] MODEL_MAP inválido, ignorando. Use JSON válido.");
    return {};
  }
}

function cleanUrl(url) {
  if (!url) return "";
  return url.replace(/\/+$/, "");
}

export function loadConfig(overrides = {}) {
  const env = { ...process.env, ...overrides };

  const port = parseInt(env.PORT || env.OCCLAUDE_PORT || "20128", 10);
  const host = env.HOST || env.OCCLAUDE_HOST || "127.0.0.1";
  const upstreamType = (env.UPSTREAM_TYPE || "opencode").toLowerCase();
  const upstreamBaseUrl = cleanUrl(env.UPSTREAM_BASE_URL || env.ANTHROPIC_BASE_URL || "https://opencode.ai/zen/v1");
  const upstreamApiKey = env.UPSTREAM_API_KEY || env.ANTHROPIC_API_KEY || env.OPENAI_API_KEY || "";
  const defaultModel = env.DEFAULT_MODEL || "opencode/claude-sonnet-4-5";
  const modelMap = parseModelMap(env.MODEL_MAP || "{}");
  const requestTimeoutMs = parseInt(env.REQUEST_TIMEOUT_MS || "120000", 10);
  const authToken = env.AUTH_TOKEN || env.ANTHROPIC_AUTH_TOKEN || "";
  const logLevel = (env.LOG_LEVEL || "info").toLowerCase();

  // Validar tipos
  const validTypes = ["anthropic", "openai", "opencode"];
  const normalizedType = validTypes.includes(upstreamType) ? upstreamType : "anthropic";
  if (normalizedType !== upstreamType) {
    console.warn(`[config] UPSTREAM_TYPE "${upstreamType}" inválido, usando "${normalizedType}"`);
  }

  return {
    port: Number.isNaN(port) ? 20128 : port,
    host,
    upstream: {
      type: normalizedType,
      baseUrl: upstreamBaseUrl,
      apiKey: upstreamApiKey,
    },
    defaultModel,
    modelMap,
    requestTimeoutMs: Number.isNaN(requestTimeoutMs) ? 120000 : requestTimeoutMs,
    authToken,
    logLevel,
  };
}

export function resolveModel(requestedModel, config) {
  if (!requestedModel) return config.defaultModel;
  // Mapeamento exato
  if (config.modelMap[requestedModel]) return config.modelMap[requestedModel];
  // Suporte a prefixo opencode/ já passado
  return requestedModel;
}

export const config = loadConfig();
