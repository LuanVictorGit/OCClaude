/**
 * Adapter: Anthropic Messages -> OpenAI Chat Completions
 */

function anthropicSystemToOpenAI(system) {
  if (!system) return null;
  if (typeof system === "string") return { role: "system", content: system };
  if (Array.isArray(system)) {
    const text = system
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    if (text) return { role: "system", content: text };
  }
  return null;
}

function anthropicContentToOpenAI(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  // Mapear blocos anthropic para openai content
  const parts = [];
  for (const block of content) {
    if (block.type === "text") {
      parts.push({ type: "text", text: block.text });
    } else if (block.type === "image") {
      const src = block.source;
      if (src?.type === "base64") {
        parts.push({
          type: "image_url",
          image_url: { url: `data:${src.media_type};base64,${src.data}` },
        });
      } else if (src?.type === "url") {
        parts.push({ type: "image_url", image_url: { url: src.url } });
      }
    } else if (block.type === "tool_use") {
      // tool_use vem como assistant tool_calls, não como content
      // mas em mensagens tool_result já é user
      continue;
    } else if (block.type === "tool_result") {
      // tool_result é convertido em mensagem separada tipo tool
      // será tratado no loop de mensagens
      continue;
    }
  }
  if (parts.length === 0) return "";
  if (parts.length === 1 && parts[0].type === "text") return parts[0].text;
  return parts;
}

function extractToolResults(content) {
  if (!Array.isArray(content)) return [];
  return content.filter((b) => b.type === "tool_result");
}

export function anthropicToOpenAI(anthReq) {
  const { model, messages = [], system, tools, tool_choice, temperature, top_p, top_k, max_tokens, stop_sequences, stream } = anthReq;

  const openaiMessages = [];

  const sysMsg = anthropicSystemToOpenAI(system);
  if (sysMsg) openaiMessages.push(sysMsg);

  for (const msg of messages) {
    const role = msg.role;

    // Mensagem com tool_result precisa virar múltiplas mensagens tool
    if (role === "user" && Array.isArray(msg.content)) {
      const toolResults = extractToolResults(msg.content);
      if (toolResults.length > 0) {
        // Parte texto do user (se houver)
        const textBlocks = msg.content.filter((b) => b.type === "text");
        const imageBlocks = msg.content.filter((b) => b.type === "image");
        if (textBlocks.length || imageBlocks.length) {
          const content = anthropicContentToOpenAI(
            msg.content.filter((b) => b.type !== "tool_result")
          );
          if (content !== "" && !(Array.isArray(content) && content.length === 0)) {
            openaiMessages.push({ role: "user", content });
          }
        }
        for (const tr of toolResults) {
          let toolContent = tr.content;
          if (Array.isArray(toolContent)) {
            toolContent = toolContent.map((c) => (c.type === "text" ? c.text : JSON.stringify(c))).join("\n");
          } else if (typeof toolContent !== "string") {
            toolContent = JSON.stringify(toolContent);
          }
          openaiMessages.push({
            role: "tool",
            tool_call_id: tr.tool_use_id,
            content: toolContent || "",
          });
        }
        continue;
      }
    }

    if (role === "assistant" && Array.isArray(msg.content)) {
      const toolUses = msg.content.filter((b) => b.type === "tool_use");
      const textBlocks = msg.content.filter((b) => b.type === "text");
      if (toolUses.length > 0) {
        const content = textBlocks.map((b) => b.text).join("\n") || null;
        openaiMessages.push({
          role: "assistant",
          content,
          tool_calls: toolUses.map((tu) => ({
            id: tu.id,
            type: "function",
            function: { name: tu.name, arguments: JSON.stringify(tu.input || {}) },
          })),
        });
        continue;
      }
    }

    // Caso geral
    let content = anthropicContentToOpenAI(msg.content);
    // Se content for array vazio e não tem tool, pular
    if (Array.isArray(content) && content.length === 0) content = "";
    openaiMessages.push({ role, content });
  }

  const openaiReq = {
    model,
    messages: openaiMessages,
    stream: Boolean(stream),
  };

  if (temperature !== undefined) openaiReq.temperature = temperature;
  if (top_p !== undefined) openaiReq.top_p = top_p;
  // top_k não existe no OpenAI, ignorar ou mapear se provedor suportar
  if (max_tokens !== undefined) openaiReq.max_tokens = max_tokens;
  if (stop_sequences) openaiReq.stop = stop_sequences;

  if (tools && tools.length > 0) {
    openaiReq.tools = tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description || "",
        parameters: t.input_schema || { type: "object", properties: {} },
      },
    }));
  }

  if (tool_choice) {
    if (tool_choice.type === "auto") openaiReq.tool_choice = "auto";
    else if (tool_choice.type === "any") openaiReq.tool_choice = "required";
    else if (tool_choice.type === "tool") {
      openaiReq.tool_choice = { type: "function", function: { name: tool_choice.name } };
    } else if (tool_choice.type === "none") openaiReq.tool_choice = "none";
  }

  return openaiReq;
}
