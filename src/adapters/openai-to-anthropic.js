/**
 * Adapter: OpenAI -> Anthropic (resposta e streaming)
 */

function generateId(prefix = "msg") {
  return `${prefix}_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
}

function mapFinishReason(openaiReason) {
  switch (openaiReason) {
    case "stop":
      return "end_turn";
    case "length":
      return "max_tokens";
    case "tool_calls":
      return "tool_use";
    case "content_filter":
      return "end_turn";
    default:
      return "end_turn";
  }
}

export function openAIToAnthropic(openaiRes, originalModel) {
  const choice = openaiRes.choices?.[0];
  const message = choice?.message || {};
  const content = [];

  if (message.content) {
    content.push({ type: "text", text: message.content });
  }

  if (message.tool_calls) {
    for (const tc of message.tool_calls) {
      let input = {};
      try {
        input = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        input = { _raw: tc.function.arguments };
      }
      content.push({
        type: "tool_use",
        id: tc.id,
        name: tc.function.name,
        input,
      });
    }
  }

  if (content.length === 0) {
    content.push({ type: "text", text: "" });
  }

  return {
    id: openaiRes.id || generateId("msg"),
    type: "message",
    role: "assistant",
    content,
    model: openaiRes.model || originalModel,
    stop_reason: mapFinishReason(choice?.finish_reason),
    stop_sequence: null,
    usage: {
      input_tokens: openaiRes.usage?.prompt_tokens ?? 0,
      output_tokens: openaiRes.usage?.completion_tokens ?? 0,
    },
  };
}

// Streaming: traduz chunks OpenAI SSE -> eventos Anthropic SSE
// Mantém estado por conexão

export function createOpenAIToAnthropicStreamTranslator(model) {
  let messageId = generateId("msg");
  let hasStarted = false;
  let contentBlockIndex = 0;
  let contentBlockOpen = false;
  let toolCallStates = new Map(); // index -> {id, name, args}
  let inputTokens = 0;
  let outputTokens = 0;
  let openAIId = null;
  let finished = false;

  function* translateChunk(openaiChunk) {
    if (!hasStarted) {
      hasStarted = true;
      yield {
        event: "message_start",
        data: {
          type: "message_start",
          message: {
            id: messageId,
            type: "message",
            role: "assistant",
            content: [],
            model,
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        },
      };
      // Abrir primeiro bloco de texto
      yield {
        event: "content_block_start",
        data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      };
      contentBlockOpen = true;
      contentBlockIndex = 0;
    }

    const choice = openaiChunk.choices?.[0];
    if (!choice) {
      if (openaiChunk.usage) {
        inputTokens = openaiChunk.usage.prompt_tokens ?? inputTokens;
        outputTokens = openaiChunk.usage.completion_tokens ?? outputTokens;
      }
      return;
    }

    if (openAIId === null && openaiChunk.id) openAIId = openaiChunk.id;
    if (openaiChunk.usage) {
      inputTokens = openaiChunk.usage.prompt_tokens ?? inputTokens;
      outputTokens = openaiChunk.usage.completion_tokens ?? outputTokens;
    }

    const delta = choice.delta || {};

    // Conteúdo texto
    if (typeof delta.content === "string" && delta.content.length > 0) {
      // Se estávamos em bloco de tool, fechar e abrir texto
      // mas OpenAI não mistura content + tool_calls no mesmo delta normalmente
      yield {
        event: "content_block_delta",
        data: {
          type: "content_block_delta",
          index: contentBlockIndex,
          delta: { type: "text_delta", text: delta.content },
        },
      };
    }

    // Tool calls streaming
    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        let state = toolCallStates.get(idx);
        if (!state) {
          // Fechar bloco de texto atual antes de abrir tool
          if (contentBlockOpen) {
            yield {
              event: "content_block_stop",
              data: { type: "content_block_stop", index: contentBlockIndex },
            };
            contentBlockOpen = false;
          }
          contentBlockIndex += 1;
          state = { id: tc.id || "", name: tc.function?.name || "", args: "" };
          toolCallStates.set(idx, state);
          yield {
            event: "content_block_start",
            data: {
              type: "content_block_start",
              index: contentBlockIndex,
              content_block: { type: "tool_use", id: state.id, name: state.name, input: {} },
            },
          };
          contentBlockOpen = true;
        }
        if (tc.id) state.id = tc.id;
        if (tc.function?.name) {
          state.name = tc.function.name;
          // Atualizar? Não há delta separado para name, mas vamos garantir
        }
        if (tc.function?.arguments) {
          state.args += tc.function.arguments;
          yield {
            event: "content_block_delta",
            data: {
              type: "content_block_delta",
              index: contentBlockIndex,
              delta: { type: "input_json_delta", partial_json: tc.function.arguments },
            },
          };
        }
      }
    }

    if (choice.finish_reason) {
      if (contentBlockOpen) {
        yield {
          event: "content_block_stop",
          data: { type: "content_block_stop", index: contentBlockIndex },
        };
        contentBlockOpen = false;
      }
      const stopReason = mapFinishReason(choice.finish_reason);
      finished = true;
      yield {
        event: "message_delta",
        data: {
          type: "message_delta",
          delta: { stop_reason: stopReason, stop_sequence: null },
          usage: { output_tokens: outputTokens || 0 },
        },
      };
      yield {
        event: "message_stop",
        data: { type: "message_stop" },
      };
    }
  }

  function* flush() {
    if (finished) return;
    // caso não tenha terminado
    if (hasStarted && contentBlockOpen) {
      yield {
        event: "content_block_stop",
        data: { type: "content_block_stop", index: contentBlockIndex },
      };
      contentBlockOpen = false;
    }
    if (hasStarted) {
      yield {
        event: "message_delta",
        data: { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: outputTokens } },
      };
      yield { event: "message_stop", data: { type: "message_stop" } };
    }
  }

  return { translateChunk, flush };
}

export function anthropicToOpenAIStreamState() {
  // Placeholder para múltiplas direções futuras
}
