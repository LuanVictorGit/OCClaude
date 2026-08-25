/**
 * Adapter: OpenAI Responses API -> Anthropic Messages
 */

function generateId(prefix = "msg") {
  return `${prefix}_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
}

function mapFinishReason(status) {
  // Responses: completed, incomplete, failed, etc.
  // Se tiver tool calls, mapear para tool_use
  return "end_turn";
}

export function responsesToAnthropic(responsesRes, originalModel) {
  const output = responsesRes.output || [];
  const content = [];

  for (const item of output) {
    if (item.type === "message" && item.role === "assistant") {
      const c = item.content || [];
      for (const part of c) {
        if (part.type === "output_text" && part.text) {
          content.push({ type: "text", text: part.text });
        } else if (part.type === "refusal" && part.refusal) {
          content.push({ type: "text", text: part.refusal });
        }
      }
    } else if (item.type === "function_call") {
      let input = {};
      try {
        input = item.arguments ? JSON.parse(item.arguments) : {};
      } catch {
        input = { _raw: item.arguments };
      }
      content.push({
        type: "tool_use",
        id: item.call_id || item.id || generateId("toolu"),
        name: item.name,
        input,
      });
    } else if (item.type === "reasoning") {
      // reasoning pode conter summary ou content - ignorar por padrão
      // mas se tiver summary, poderíamos incluir como text
      if (item.summary) {
        const text = Array.isArray(item.summary)
          ? item.summary.map((s) => s.text || "").join("\n")
          : item.summary.text || "";
        if (text) content.push({ type: "text", text });
      }
    }
  }

  if (content.length === 0) {
    // Fallback: tentar output_text direto em alguns formatos
    if (responsesRes.output_text) {
      content.push({ type: "text", text: responsesRes.output_text });
    } else {
      content.push({ type: "text", text: "" });
    }
  }

  // Determinar stop_reason
  const hasToolUse = content.some((c) => c.type === "tool_use");
  const stopReason = hasToolUse ? "tool_use" : mapFinishReason(responsesRes.status);

  // Usage vem em diferentes formatos dependendo do provedor
  const usage = responsesRes.usage || {};
  const inputTokens = usage.input_tokens ?? usage.prompt_tokens ?? 0;
  const outputTokens = usage.output_tokens ?? usage.completion_tokens ?? 0;

  return {
    id: responsesRes.id || generateId("msg"),
    type: "message",
    role: "assistant",
    content,
    model: responsesRes.model || originalModel,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
    },
  };
}

// Streaming: traduz eventos Responses SSE -> eventos Anthropic SSE
export function createResponsesToAnthropicStreamTranslator(model) {
  let messageId = generateId("msg");
  let hasStarted = false;
  let contentBlockIndex = 0;
  let contentBlockOpen = false;
  let isInToolBlock = false;
  let toolCallStates = new Map(); // output_index or item_id -> {blockIndex, id, name, args}
  let inputTokens = 0;
  let outputTokens = 0;
  let finished = false;
  let currentTextBlockIndex = null;

  function ensureStarted() {
    const events = [];
    if (!hasStarted) {
      hasStarted = true;
      events.push({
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
      });
      // Abrir bloco de texto inicial
      events.push({
        event: "content_block_start",
        data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      });
      contentBlockOpen = true;
      isInToolBlock = false;
      contentBlockIndex = 0;
      currentTextBlockIndex = 0;
    }
    return events;
  }

  function* translateEvent(eventObj) {
    if (finished) return;
    if (!eventObj || typeof eventObj.type !== "string") return;

    const type = eventObj.type;

    // Eventos comuns do Responses API
    if (type === "response.created" || type === "response.in_progress") {
      // Usar id real se disponível
      if (eventObj.response?.id) messageId = eventObj.response.id;
      for (const e of ensureStarted()) yield e;
      if (eventObj.response?.model) model = eventObj.response.model;
      if (eventObj.response?.usage) {
        inputTokens = eventObj.response.usage.input_tokens ?? inputTokens;
        outputTokens = eventObj.response.usage.output_tokens ?? outputTokens;
      }
      return;
    }

    if (type === "response.output_item.added") {
      for (const e of ensureStarted()) yield e;
      const item = eventObj.item;
      if (!item) return;
      if (item.type === "function_call") {
        // Fechar bloco de texto se aberto
        if (contentBlockOpen) {
          yield {
            event: "content_block_stop",
            data: { type: "content_block_stop", index: contentBlockIndex },
          };
          contentBlockOpen = false;
        }
        contentBlockIndex += 1;
        const blockIndex = contentBlockIndex;
        const id = item.call_id || item.id || generateId("toolu");
        const name = item.name || "";
        toolCallStates.set(String(eventObj.output_index), { blockIndex, id, name, args: item.arguments || "" });
        // Também mapear por item id
        if (item.id) toolCallStates.set(item.id, { blockIndex, id, name, args: item.arguments || "" });
        yield {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: blockIndex,
            content_block: { type: "tool_use", id, name, input: {} },
          },
        };
        contentBlockOpen = true;
        isInToolBlock = true;
        // Se já vier com arguments completos, emitir delta
        if (item.arguments) {
          yield {
            event: "content_block_delta",
            data: {
              type: "content_block_delta",
              index: blockIndex,
              delta: { type: "input_json_delta", partial_json: item.arguments },
            },
          };
        }
      } else if (item.type === "message") {
        // Mensagem de texto - garantir bloco de texto aberto
        if (!contentBlockOpen || isInToolBlock) {
          if (contentBlockOpen) {
            yield {
              event: "content_block_stop",
              data: { type: "content_block_stop", index: contentBlockIndex },
            };
            contentBlockOpen = false;
          }
          contentBlockIndex = currentTextBlockIndex !== null ? currentTextBlockIndex : 0;
          if (isInToolBlock) {
            // Se estávamos em tool, novo bloco de texto será próximo índice
            // Mas para Muse Spark, geralmente texto vem antes de tools, não depois
            // Vamos reutilizar índice 0 se ainda não houve texto significativo
            contentBlockIndex = 0;
            if (hasStarted && contentBlockIndex === 0) {
              // Já temos bloco 0, reabrir se fechado
              yield {
                event: "content_block_start",
                data: { type: "content_block_start", index: contentBlockIndex, content_block: { type: "text", text: "" } },
              };
              contentBlockOpen = true;
              isInToolBlock = false;
            }
          }
        }
      }
      return;
    }

    if (type === "response.content_part.added") {
      for (const e of ensureStarted()) yield e;
      // part pode ser output_text
      return;
    }

    if (type === "response.output_text.delta") {
      for (const e of ensureStarted()) yield e;
      // Garantir bloco de texto aberto
      if (!contentBlockOpen || isInToolBlock) {
        if (contentBlockOpen) {
          yield {
            event: "content_block_stop",
            data: { type: "content_block_stop", index: contentBlockIndex },
          };
          contentBlockOpen = false;
        }
        // Abrir novo bloco de texto se necessário
        // Se já estamos no bloco 0 e ele foi fechado, reabrir
        if (currentTextBlockIndex !== null) {
          contentBlockIndex = currentTextBlockIndex;
        } else {
          contentBlockIndex = 0;
          currentTextBlockIndex = 0;
        }
        yield {
          event: "content_block_start",
          data: { type: "content_block_start", index: contentBlockIndex, content_block: { type: "text", text: "" } },
        };
        contentBlockOpen = true;
        isInToolBlock = false;
      }
      const delta = eventObj.delta || "";
      if (delta) {
        yield {
          event: "content_block_delta",
          data: {
            type: "content_block_delta",
            index: contentBlockIndex,
            delta: { type: "text_delta", text: delta },
          },
        };
      }
      return;
    }

    if (type === "response.output_text.done") {
      // Texto finalizado, mas manter bloco aberto até completed
      return;
    }

    if (type === "response.function_call_arguments.delta") {
      for (const e of ensureStarted()) yield e;
      const idx = String(eventObj.output_index ?? "");
      const itemId = eventObj.item_id;
      let state = toolCallStates.get(idx) || toolCallStates.get(itemId);
      if (!state && toolCallStates.size > 0) {
        // fallback para último tool call
        state = Array.from(toolCallStates.values()).pop();
      }
      if (state) {
        const delta = eventObj.delta || "";
        state.args += delta;
        yield {
          event: "content_block_delta",
          data: {
            type: "content_block_delta",
            index: state.blockIndex,
            delta: { type: "input_json_delta", partial_json: delta },
          },
        };
      }
      return;
    }

    if (type === "response.function_call_arguments.done") {
      for (const e of ensureStarted()) yield e;
      const idx = String(eventObj.output_index ?? "");
      const itemId = eventObj.item_id;
      let state = toolCallStates.get(idx) || toolCallStates.get(itemId);
      if (state && eventObj.arguments) {
        const remaining = eventObj.arguments.slice(state.args.length);
        if (remaining) {
          state.args = eventObj.arguments;
          yield {
            event: "content_block_delta",
            data: {
              type: "content_block_delta",
              index: state.blockIndex,
              delta: { type: "input_json_delta", partial_json: remaining },
            },
          };
        }
      }
      return;
    }

    if (type === "response.output_item.done") {
      for (const e of ensureStarted()) yield e;
      const item = eventObj.item;
      if (item?.type === "function_call") {
        const idx = String(eventObj.output_index ?? "");
        let state = toolCallStates.get(idx) || (item.id ? toolCallStates.get(item.id) : null);
        if (state) {
          // Garantir que argumentos finais foram enviados
          if (item.arguments && item.arguments !== state.args) {
            const remaining = item.arguments.slice(state.args.length);
            if (remaining) {
              yield {
                event: "content_block_delta",
                data: {
                  type: "content_block_delta",
                  index: state.blockIndex,
                  delta: { type: "input_json_delta", partial_json: remaining },
                },
              };
              state.args = item.arguments;
            }
          }
        }
      }
      return;
    }

    if (type === "response.completed" || type === "response.done") {
      // Finalizar todos os blocos
      const resp = eventObj.response || eventObj;
      if (resp.usage) {
        inputTokens = resp.usage.input_tokens ?? inputTokens;
        outputTokens = resp.usage.output_tokens ?? outputTokens;
      }
      if (contentBlockOpen) {
        yield {
          event: "content_block_stop",
          data: { type: "content_block_stop", index: contentBlockIndex },
        };
        contentBlockOpen = false;
      }
      // Se nunca abriu bloco (resposta vazia), garantir message_start/stop
      if (!hasStarted) {
        for (const e of ensureStarted()) yield e;
        if (contentBlockOpen) {
          yield {
            event: "content_block_stop",
            data: { type: "content_block_stop", index: contentBlockIndex },
          };
          contentBlockOpen = false;
        }
      }
      // Determinar stop_reason
      const hasTool = toolCallStates.size > 0;
      const stopReason = hasTool ? "tool_use" : "end_turn";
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
      return;
    }

    if (type === "response.failed" || type === "response.error") {
      if (contentBlockOpen) {
        yield {
          event: "content_block_stop",
          data: { type: "content_block_stop", index: contentBlockIndex },
        };
        contentBlockOpen = false;
      }
      finished = true;
      yield {
        event: "message_delta",
        data: {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: outputTokens },
        },
      };
      yield { event: "message_stop", data: { type: "message_stop" } };
      return;
    }

    // Ignorar outros eventos (reasoning, etc.) por enquanto
    // Para reasoning, poderíamos mapear para text também
    if (type.includes("reasoning")) {
      // Se houver delta de reasoning, ignorar ou logar
      return;
    }
  }

  function* flush() {
    if (finished) return;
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
        data: {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: outputTokens },
        },
      };
      yield { event: "message_stop", data: { type: "message_stop" } };
      finished = true;
    }
  }

  return { translateEvent, flush };
}
