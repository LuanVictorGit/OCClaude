import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server/index.js";

function mockUpstream(handler) {
  const originalFetch = global.fetch;
  global.fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input?.url || String(input);
    // Não interceptar chamadas para o próprio servidor local
    if (urlStr.includes("127.0.0.1") || urlStr.includes("localhost")) {
      return originalFetch(input, init);
    }
    return handler(urlStr, init, input);
  };
  return () => { global.fetch = originalFetch; };
}

function request(server, opts) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const url = `http://${addr.address}:${addr.port}${opts.path}`;
    const req = global.fetch
      ? null
      : null;
    // Use fetch mesmo para testar servidor local
    fetch(url, {
      method: opts.method || "GET",
      headers: opts.headers || {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    }).then(async (res) => {
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { json = text; }
      resolve({ status: res.status, headers: res.headers, body: json, text });
    }).catch(reject);
  });
}

describe("OCClaude server", () => {
  let server;
  let port;

  before(async () => {
    const cfg = {
      port: 0,
      host: "127.0.0.1",
      upstream: { type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "test-key" },
      defaultModel: "claude-sonnet-4-5",
      modelMap: { "haiku": "claude-haiku-4-5" },
      requestTimeoutMs: 5000,
      authToken: "",
      logLevel: "error",
    };
    server = createServer(cfg);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = server.address().port;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  it("GET / health should return ok", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, "ok");
    assert.equal(data.name, "occlaude");
  });

  it("GET / should return ok", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
  });

  it("GET /v1/models should list models", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/models`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.object, "list");
    assert.ok(Array.isArray(data.data));
    assert.ok(data.data.some(m => m.id === "claude-sonnet-4-5"));
  });

  it("POST /v1/messages/count_tokens should estimate", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/messages/count_tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hello world" }] }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(typeof data.input_tokens === "number");
    assert.ok(data.input_tokens > 0);
  });

  it("POST /v1/messages should proxy anthropic and map model", async () => {
    let capturedModel = null;
    const restore = mockUpstream(async (url, opts) => {
      const body = JSON.parse(opts.body);
      capturedModel = body.model;
      return new Response(JSON.stringify({
        id: "msg_test",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "olá" }],
        model: body.model,
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 5 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "haiku",
        max_tokens: 100,
        messages: [{ role: "user", content: "oi" }],
      }),
    });
    restore();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.content[0].text, "olá");
    assert.equal(capturedModel, "claude-haiku-4-5", "deve mapear haiku -> claude-haiku-4-5");
  });

  it("POST /v1/messages should use default model when not provided", async () => {
    let capturedModel = null;
    const restore = mockUpstream(async (url, opts) => {
      const body = JSON.parse(opts.body);
      capturedModel = body.model;
      return new Response(JSON.stringify({
        id: "msg_test2", type: "message", role: "assistant",
        content: [{ type: "text", text: "default" }], model: body.model,
        stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 5 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ max_tokens: 10, messages: [{ role: "user", content: "hi" }] }),
    });
    restore();
    assert.equal(res.status, 200);
    assert.equal(capturedModel, "claude-sonnet-4-5");
  });

  it("POST /v1/messages should return upstream error", async () => {
    const restore = mockUpstream(async () => {
      return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "model not found" } }), { status: 404, headers: { "Content-Type": "application/json" } });
    });
    const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "invalid", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }),
    });
    restore();
    assert.equal(res.status, 404);
    const data = await res.json();
    assert.equal(data.error.message.includes("model not found") || data.error.message.includes("Upstream"), true);
  });

  it("should return 404 for unknown route", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/unknown`);
    assert.equal(res.status, 404);
  });
});

describe("OpenAI provider translation", () => {
  let server;
  let port;

  before(async () => {
    const cfg = {
      port: 0,
      host: "127.0.0.1",
      upstream: { type: "openai", baseUrl: "https://api.openai.com", apiKey: "sk-test" },
      defaultModel: "gpt-4o",
      modelMap: { "sonnet": "gpt-4o" },
      requestTimeoutMs: 5000,
      authToken: "",
      logLevel: "error",
    };
    server = createServer(cfg);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = server.address().port;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  it("should translate Anthropic request to OpenAI and back", async () => {
    let capturedBody = null;
    const restore = mockUpstream(async (url, opts) => {
      capturedBody = JSON.parse(opts.body);
      assert.ok(url.includes("/v1/chat/completions"));
      assert.equal(capturedBody.model, "gpt-4o");
      assert.ok(Array.isArray(capturedBody.messages));
      return new Response(JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 123,
        model: "gpt-4o",
        choices: [{ index: 0, message: { role: "assistant", content: "hello from openai" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 10, total_tokens: 15 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "sonnet",
        max_tokens: 100,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    restore();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.content[0].text, "hello from openai");
    assert.equal(data.model, "gpt-4o");
    assert.equal(data.usage.input_tokens, 5);
  });

  it("should handle tool_use translation", async () => {
    const restore = mockUpstream(async (url, opts) => {
      return new Response(JSON.stringify({
        id: "chatcmpl-tool",
        object: "chat.completion",
        created: 123,
        model: "gpt-4o",
        choices: [{
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "call_123", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"Paris\"}" } }],
          },
          finish_reason: "tool_calls",
        }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o",
        max_tokens: 100,
        messages: [{ role: "user", content: "weather?" }],
        tools: [{ name: "get_weather", description: "get weather", input_schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } }],
      }),
    });
    restore();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.stop_reason, "tool_use");
    assert.equal(data.content[0].type, "tool_use");
    assert.equal(data.content[0].name, "get_weather");
    assert.equal(data.content[0].input.city, "Paris");
  });
});

describe("config", () => {
  it("should load defaults", async () => {
    const { loadConfig } = await import("../src/config/index.js");
    const cfg = loadConfig({});
    assert.ok(cfg.port);
    assert.ok(cfg.host);
    assert.ok(cfg.upstream.type);
  });

  it("should resolve model mapping", async () => {
    const { resolveModel } = await import("../src/config/index.js");
    const cfg = { defaultModel: "default", modelMap: { a: "b" } };
    assert.equal(resolveModel("a", cfg), "b");
    assert.equal(resolveModel("unknown", cfg), "unknown");
    assert.equal(resolveModel(null, cfg), "default");
  });
});
