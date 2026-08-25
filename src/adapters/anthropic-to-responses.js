/**
 * Adapter: Anthropic Messages -> OpenAI Responses API (usado pelo Zen para Muse Spark, GPT, Grok)
 */

function joinSystem(system) {
  if (!system) return null;
  if (typeof system === "string") return system;
  if (Array.isArray(system)) {
    return system
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
  }
  return null;
}

function extractText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function anthropicContentToInputContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (block.type === "text") {
      parts.push({ type: "input_text", text: block.text });
    } else if (block.type === "image") {
      const src = block.source;
      if (src?.type === "base64") {
        parts.push({
          type: "input_image",
          image_url: `data:${src.media_type};base64,${src.data}`,
          detail: "auto",
        });
      } else if (src?.type === "url") {
        parts.push({ type: "input_image", image_url: src.url, detail: "auto" });
      }
    }
    // tool_use e tool_result são tratados fora
  }
  if (parts.length === 0) return "";
  if (parts.length === 1 && parts[0].type === "input_text") return parts[0].text;
  return parts;
}

export function anthropicToResponses(anthReq) {
  const {
    model,
    messages = [],
    system,
    tools,
    tool_choice,
    temperature,
    top_p,
    top_k,
    max_tokens,
    stop_sequences,
    stream,
  } = anthReq;

  const instructions = joinSystem(system);
  const input = [];

  for (const msg of messages) {
    const role = msg.role;

    // Mensagens de usuário podem conter tool_result
    if (role === "user" && Array.isArray(msg.content)) {
      const toolResults = msg.content.filter((b) => b.type === "tool_result");
      const otherBlocks = msg.content.filter((b) => b.type !== "tool_result");

      if (toolResults.length > 0) {
        // Se houver texto/imagem junto com tool_result, enviar primeiro
        if (otherBlocks.length > 0) {
          const content = anthropicContentToInputContent(otherBlocks);
          if (content !== "" && !(Array.isArray(content) && content.length === 0)) {
            input.push({ role: "user", content });
          }
        }
        for (const tr of toolResults) {
          let output = tr.content;
          if (Array.isArray(output)) {
            output = output.map((c) => (c.type === "text" ? c.text : JSON.stringify(c))).join("\n");
          } else if (typeof output !== "string") {
            output = JSON.stringify(output ?? "");
          }
          input.push({
            type: "function_call_output",
            call_id: tr.tool_use_id,
            output: output || "",
          });
        }
        continue;
      }
    }

    // Mensagens de assistant com tool_use
    if (role === "assistant" && Array.isArray(msg.content)) {
      const toolUses = msg.content.filter((b) => b.type === "tool_use");
      const textBlocks = msg.content.filter((b) => b.type === "text");

      if (toolUses.length > 0) {
        if (textBlocks.length > 0) {
          const text = textBlocks.map((b) => b.text).join("\n");
          if (text) input.push({ role: "assistant", content: text });
        }
        for (const tu of toolUses) {
          input.push({
            type: "function_call",
            call_id: tu.id,
            name: tu.name,
            arguments: JSON.stringify(tu.input || {}),
          });
        }
        continue;
      }
    }

    // Caso geral
    let content;
    if (role === "user" || role === "assistant") {
      if (typeof msg.content === "string") {
        content = msg.content;
      } else {
        content = anthropicContentToInputContent(msg.content);
        if (Array.isArray(content) && content.length === 0) content = "";
      }
      // Para assistant, se content for array de input_text, converter para string simples
      // Responses aceita string ou array, mas vamos manter compatível
      input.push({ role, content });
    } else if (role === "system") {
      // Mensagens system dentro de messages (raro) -> tratar como instructions ou system
      const text = extractText(msg.content);
      if (text) input.push({ role: "system", content: text });
    } else {
      // fallback
      input.push({ role, content: anthropicContentToInputContent(msg.content) });
    }
  }

  // Se não houver input (ex: só system), garantir pelo menos um item vazio?
  // Não necessário.

  const req = {
    model,
    input,
    stream: Boolean(stream),
  };

  if (instructions) req.instructions = instructions;
  if (temperature !== undefined) req.temperature = temperature;
  if (top_p !== undefined) req.top_p = top_p;
  // top_k não existe no Responses, ignorar
  if (max_tokens !== undefined) req.max_output_tokens = max_tokens;
  // stop_sequences não suportado diretamente, ignorar

  if (tools && tools.length > 0) {
    req.tools = tools.map((t) => ({
      type: "function",
      name: t.name,
      description: t.description || "",
      parameters: t.input_schema || { type: "object", properties: {} },
      // strict false para não quebrar schemas incompletos do Claude
      strict: false,
    }));
  }

  if (tool_choice) {
    if (tool_choice.type === "auto") req.tool_choice = "auto";
    else if (tool_choice.type === "any") req.tool_choice = "required";
    else if (tool_choice.type === "tool") {
      req.tool_choice = { type: "function", name: tool_choice.name };
    } else if (tool_choice.type === "none") req.tool_choice = "none";
  }

  return req;
}
