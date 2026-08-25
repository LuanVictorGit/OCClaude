/**
 * Helper para roteamento de modelos no OpenCode Zen
 * Baseado em https://opencode.ai/docs/zen/#endpoints
 */

export function stripOpencodePrefix(model) {
  if (!model) return model;
  if (model.startsWith("opencode/")) return model.slice("opencode/".length);
  return model;
}

export function isResponsesModel(model) {
  const id = stripOpencodePrefix(model).toLowerCase();
  return (
    id.startsWith("muse-spark") ||
    id.startsWith("gpt-") ||
    id.startsWith("grok-")
  );
}

export function isAnthropicModel(model) {
  const id = stripOpencodePrefix(model).toLowerCase();
  return id.startsWith("claude-") || id.startsWith("qwen3");
}

export function isChatModel(model) {
  // Default para chat completions (DeepSeek, MiniMax, GLM, Kimi, etc.)
  return !isResponsesModel(model) && !isAnthropicModel(model);
}

export function getZenEndpoint(model, baseUrl) {
  const clean = (baseUrl || "").replace(/\/+$/, "");
  const isV1 = clean.endsWith("/v1");
  if (isAnthropicModel(model)) {
    return { url: isV1 ? `${clean}/messages` : `${clean}/v1/messages`, api: "anthropic" };
  }
  if (isResponsesModel(model)) {
    return { url: isV1 ? `${clean}/responses` : `${clean}/v1/responses`, api: "responses" };
  }
  return { url: isV1 ? `${clean}/chat/completions` : `${clean}/v1/chat/completions`, api: "chat" };
}
