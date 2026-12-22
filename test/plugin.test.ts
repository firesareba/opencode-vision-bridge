import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createVisionBridgePlugin, createVisionBridgeV2Plugin, ImageStore, resizeImageIfNeeded, resolveConfig } from "../dist/index.js";
import { callVisionModel } from "../dist/vision-client.js";
import { findInlineImageDataUris, parseImageDataUri } from "../dist/image-detect.js";

// Valid tiny 1x1 PNG base64 string (padded to >64 chars for inline data URI detection tests)
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

interface RecordedCall {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

function createMockFetch(replyText: string) {
  const calls: RecordedCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ url, body, headers: rawHeaders });

    if (url.includes("/v1/messages")) {
      return new Response(
        JSON.stringify({
          model: "claude-sonnet-4-20250514",
          content: [{ type: "text", text: replyText }],
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (url.includes(":generateContent")) {
      return new Response(
        JSON.stringify({
          modelVersion: "gemini-2.5-flash",
          candidates: [{ content: { parts: [{ text: replyText }] } }],
          usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6, totalTokenCount: 18 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    return new Response(
      JSON.stringify({
        model: "gpt-4o-mini",
        choices: [{ message: { content: replyText } }],
        usage: { prompt_tokens: 15, completion_tokens: 7, total_tokens: 22 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  return { fetchImpl, calls };
}

function makeFakePluginCtx() {
  return {
    client: {} as any,
    project: { id: "test-proj" } as any,
    directory: "/tmp/test-project",
    worktree: "/tmp/test-project",
    experimental_workspace: { register() {} },
    serverUrl: new URL("http://localhost:4096"),
    $: {} as any,
  };
}

describe("image detection", () => {
  it("parses valid image data URIs", () => {
    const parsed = parseImageDataUri(TINY_PNG_DATA_URL);
    assert.ok(parsed);
    assert.equal(parsed.mime, "image/png");
    assert.equal(parsed.base64, TINY_PNG_BASE64);
    assert.ok(parsed.sizeBytes > 0);
  });

  it("finds inline data URIs inside tool output text", () => {
    const text = `Screenshot captured:\n${TINY_PNG_DATA_URL}\nDone.`;
    const found = findInlineImageDataUris(text);
    assert.equal(found.length, 1);
    assert.equal(found[0].mime, "image/png");
    assert.equal(found[0].base64, TINY_PNG_BASE64);
  });
});

describe("ImageStore", () => {
  it("deduplicates identical images within a session and evicts oldest", () => {
    const store = new ImageStore(2);
    const first = store.register({
      sessionID: "s1",
      mime: "image/png",
      base64: TINY_PNG_BASE64,
      source: "chat",
    });
    const dup = store.register({
      sessionID: "s1",
      mime: "image/png",
      base64: TINY_PNG_BASE64,
      source: "tool-attachment",
    });
    assert.equal(first.isNew, true);
    assert.equal(dup.isNew, false);
    assert.equal(dup.image.id, first.image.id);

    store.register({ sessionID: "s1", mime: "image/png", base64: "AAAA", source: "chat" });
    store.register({ sessionID: "s1", mime: "image/png", base64: "BBBB", source: "chat" });
    const list = store.list("s1");
    assert.equal(list.length, 2);
    assert.equal(store.get("s1", first.image.id), undefined);
  });
});

describe("vision-client isolation", () => {
  it("sends ONLY image + prompt to OpenAI-compatible vision API", async () => {
    const { fetchImpl, calls } = createMockFetch("A red button labeled Submit.");
    const cfg = resolveConfig(
      {
        provider: "openai",
        baseURL: "http://localhost:11434/v1",
        model: "qwen2.5vl:7b",
      },
      {},
    );

    const res = await callVisionModel(
      cfg,
      {
        images: [{ mime: "image/png", base64: TINY_PNG_BASE64, dataUrl: TINY_PNG_DATA_URL }],
        prompt: "What text is on the button?",
      },
      fetchImpl,
    );

    assert.equal(res.text, "A red button labeled Submit.");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://localhost:11434/v1/chat/completions");
    assert.equal(calls[0].body.tools, undefined);
    const messages = calls[0].body.messages as Array<{ role: string; content: any }>;
    assert.equal(messages.length, 2);
    assert.equal(messages[0].role, "system");
    assert.equal(messages[1].role, "user");
    assert.equal(messages[1].content[0].text, "What text is on the button?");
    assert.equal(messages[1].content[1].type, "image_url");
  });

  it("supports Anthropic vision payload format", async () => {
    const { fetchImpl, calls } = createMockFetch("Error code 502.");
    const cfg = resolveConfig(
      {
        provider: "anthropic",
        apiKey: "test-key",
        model: "claude-sonnet-4-20250514",
      },
      {},
    );

    const res = await callVisionModel(
      cfg,
      {
        images: [{ mime: "image/png", base64: TINY_PNG_BASE64, dataUrl: TINY_PNG_DATA_URL }],
        prompt: "Read the error code.",
      },
      fetchImpl,
    );

    assert.equal(res.text, "Error code 502.");
    assert.equal(calls[0].url, "https://api.anthropic.com/v1/messages");
    assert.equal(calls[0].headers["x-api-key"], "test-key");
  });

  it("supports Gemini vision payload format", async () => {
    const { fetchImpl, calls } = createMockFetch("Chart shows upward trend.");
    const cfg = resolveConfig(
      {
        provider: "gemini",
        apiKey: "gem-key",
        model: "gemini-2.5-flash",
      },
      {},
    );

    const res = await callVisionModel(
      cfg,
      {
        images: [{ mime: "image/png", base64: TINY_PNG_BASE64, dataUrl: TINY_PNG_DATA_URL }],
        prompt: "Describe the chart.",
      },
      fetchImpl,
    );

    assert.equal(res.text, "Chart shows upward trend.");
    assert.ok(calls[0].url.includes("gemini-2.5-flash:generateContent?key=gem-key"));
  });
});

describe("VisionBridgePlugin hooks & tools", () => {
  it("intercepts chat attachments, replaces them with vision summary, and supports vision_ask follow-ups", async () => {
    let callNum = 0;
    const { calls } = createMockFetch("placeholder");
    const fetchImpl: typeof fetch = async (input, init) => {
      callNum++;
      const url = typeof input === "string" ? input : input.toString();
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ url, body, headers: (init?.headers ?? {}) as Record<string, string> });
      const text =
        callNum === 1
          ? "A login modal with a disabled Sign In button."
          : "The error message below the password input says: Invalid API key.";
      return new Response(
        JSON.stringify({
          model: "qwen2.5vl:7b",
          choices: [{ message: { content: text } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const pluginFactory = createVisionBridgePlugin({ fetchImpl, env: {} });
    const hooks = await pluginFactory(makeFakePluginCtx(), {
      provider: "openai",
      baseURL: "http://localhost:11434/v1",
      model: "qwen2.5vl:7b",
    });

    // Simulate chat.message with an image FilePart
    const chatOutput = {
      message: { id: "m1", sessionID: "sess-1", role: "user" } as any,
      parts: [
        { id: "p1", sessionID: "sess-1", messageID: "m1", type: "text", text: "Why can't I sign in?" },
        {
          id: "p2",
          sessionID: "sess-1",
          messageID: "m1",
          type: "file",
          mime: "image/png",
          filename: "login.png",
          url: TINY_PNG_DATA_URL,
        },
      ] as any[],
    };

    await hooks["chat.message"]!({ sessionID: "sess-1" }, chatOutput);

    // Ensure the raw image FilePart is completely gone
    assert.equal(chatOutput.parts.some((p) => p.type === "file"), false);
    assert.equal(chatOutput.parts[1].type, "text");
    assert.ok(chatOutput.parts[1].text.includes("img_1"));
    assert.ok(chatOutput.parts[1].text.includes("login.png"));
    assert.ok(chatOutput.parts[1].text.includes("disabled Sign In button"));

    // Now the main model calls vision_ask with a specific follow-up question
    const answer = await hooks.tool!.vision_ask.execute(
      {
        question: "Read the exact error message under the password field.",
        image_ids: ["img_1"],
      },
      {
        sessionID: "sess-1",
        messageID: "m2",
        agent: "build",
        directory: "/tmp/test-project",
        worktree: "/tmp/test-project",
        abort: new AbortController().signal,
        metadata() {},
        async ask() {},
      },
    );

    assert.equal(typeof answer, "object");
    if (typeof answer === "object") {
      assert.ok(answer.output.includes("Invalid API key."));
    }
    assert.equal(calls.length, 2);
    // Verify the follow-up prompt is sent verbatim to the vision model with NO tools
    const secondMessages = calls[1].body.messages as Array<{ role: string; content: any }>;
    assert.equal(
      secondMessages[1].content[0].text,
      "Read the exact error message under the password field.",
    );
    assert.equal(calls[1].body.tools, undefined);
  });

  it("strips image attachments from MCP tool results in experimental.chat.messages.transform", async () => {
    const { fetchImpl, calls } = createMockFetch("Browser screenshot showing a 404 page.");
    const pluginFactory = createVisionBridgePlugin({ fetchImpl, env: {} });
    const hooks = await pluginFactory(makeFakePluginCtx(), {
      provider: "openai",
      baseURL: "http://localhost:11434/v1",
      model: "qwen2.5vl:7b",
    });

    const messages = [
      {
        info: { id: "m1", sessionID: "sess-mcp", role: "assistant" } as any,
        parts: [
          {
            id: "tp1",
            sessionID: "sess-mcp",
            messageID: "m1",
            type: "tool",
            callID: "c1",
            tool: "playwright_screenshot",
            state: {
              status: "completed",
              input: {},
              output: "Captured page screenshot.",
              title: "Screenshot",
              metadata: {},
              time: { start: 1, end: 2 },
              attachments: [
                {
                  id: "att1",
                  sessionID: "sess-mcp",
                  messageID: "m1",
                  type: "file",
                  mime: "image/png",
                  filename: "page.png",
                  url: TINY_PNG_DATA_URL,
                },
              ],
            },
          },
        ] as any[],
      },
    ];

    await hooks["experimental.chat.messages.transform"]!({}, { messages });

    const toolState = messages[0].parts[0].state;
    assert.equal(toolState.attachments.length, 0);
    assert.ok(toolState.output.includes("img_1"));
    assert.ok(toolState.output.includes("404 page"));
    assert.equal(calls.length, 1);

    // Running transform a second time (next turn) must NOT re-call the vision model
    await hooks["experimental.chat.messages.transform"]!({}, { messages });
    assert.equal(calls.length, 1);
  });

  it("replaces inline base64 data URIs in tool.execute.after", async () => {
    const { fetchImpl } = createMockFetch("Terminal graph rendered as PNG.");
    const pluginFactory = createVisionBridgePlugin({ fetchImpl, env: {} });
    const hooks = await pluginFactory(makeFakePluginCtx(), {
      provider: "openai",
      baseURL: "http://localhost:11434/v1",
      model: "qwen2.5vl:7b",
    });

    const output = {
      title: "Shell",
      output: `Result:\n${TINY_PNG_DATA_URL}\nDone.`,
      metadata: {},
    };

    await hooks["tool.execute.after"]!(
      { tool: "bash", sessionID: "sess-sh", callID: "c2", args: { command: "render.sh" } },
      output,
    );

    assert.equal(output.output.includes("data:image/png;base64,"), false);
    assert.ok(output.output.includes("img_1"));
    assert.ok(output.output.includes("Terminal graph rendered as PNG."));
  });

  it("still strips images even if vision model is unconfigured (never leaks bytes to main model)", async () => {
    const pluginFactory = createVisionBridgePlugin({ env: {} });
    const hooks = await pluginFactory(makeFakePluginCtx(), {
      provider: "openai",
      // Missing API key and non-local default baseURL
    });

    const chatOutput = {
      message: { id: "m1", sessionID: "sess-nokey", role: "user" } as any,
      parts: [
        {
          id: "p1",
          sessionID: "sess-nokey",
          messageID: "m1",
          type: "file",
          mime: "image/png",
          url: TINY_PNG_DATA_URL,
        },
      ] as any[],
    };

    await hooks["chat.message"]!({ sessionID: "sess-nokey" }, chatOutput);
    assert.equal(chatOutput.parts[0].type, "text");
    assert.ok(chatOutput.parts[0].text.includes("img_1"));
    assert.ok(chatOutput.parts[0].text.includes("No API key configured"));
  });

  it("caps auto-descriptions per turn on old chats and prioritizes newest images", async () => {
    const { fetchImpl, calls } = createMockFetch("Recent screenshot.");
    const pluginFactory = createVisionBridgePlugin({ fetchImpl, env: {} });
    const hooks = await pluginFactory(makeFakePluginCtx(), {
      provider: "openai",
      baseURL: "http://localhost:11434/v1",
      model: "qwen2.5vl:7b",
      maxAutoDescribePerTurn: 1,
    });

    const imgOld = `data:image/png;base64,${TINY_PNG_BASE64}`;
    // Use a slightly different valid base64 payload for the newer image
    const imgNew = `data:image/png;base64,${TINY_PNG_BASE64.slice(0, -4)}AAAA`;

    const messages = [
      {
        info: { id: "m1", sessionID: "sess-old", role: "user" } as any,
        parts: [
          {
            id: "p-old",
            sessionID: "sess-old",
            messageID: "m1",
            type: "file",
            mime: "image/png",
            filename: "old.png",
            url: imgOld,
          },
        ] as any[],
      },
      {
        info: { id: "m2", sessionID: "sess-old", role: "user" } as any,
        parts: [
          {
            id: "p-new",
            sessionID: "sess-old",
            messageID: "m2",
            type: "file",
            mime: "image/png",
            filename: "new.png",
            url: imgNew,
          },
        ] as any[],
      },
    ];

    await hooks["experimental.chat.messages.transform"]!({}, { messages });

    // Only the newest image should have triggered a vision call
    assert.equal(calls.length, 1);
    assert.ok(messages[1].parts[0].text.includes("Recent screenshot."));
    // Older image is still stripped and assigned an ID for on-demand vision_ask
    assert.equal(messages[0].parts[0].type, "text");
    assert.ok(messages[0].parts[0].text.includes("auto-description skipped"));
    assert.ok(messages[0].parts[0].text.includes("vision_ask"));
  });

  it("registers and executes /strip-images command without calling the vision model", async () => {
    const { fetchImpl, calls } = createMockFetch("Should never be called.");
    const pluginFactory = createVisionBridgePlugin({ fetchImpl, env: {} });
    const hooks = await pluginFactory(makeFakePluginCtx(), {
      provider: "openai",
      baseURL: "http://localhost:11434/v1",
      model: "qwen2.5vl:7b",
    });

    // Registers slash command in OpenCode config
    const openCodeConfig: any = {};
    await hooks.config!(openCodeConfig);
    assert.ok(openCodeConfig.command["strip-images"]);

    // Run `/strip-images all`
    const cmdOut = { parts: [] as any[] };
    await hooks["command.execute.before"]!(
      { command: "strip-images", sessionID: "sess-strip", arguments: "all" },
      cmdOut,
    );
    assert.ok(cmdOut.parts[0].text.includes("Strip mode enabled for all historical chats"));

    // Historical image in another session is now stripped silently with 0 vision API calls
    const messages = [
      {
        info: { id: "m1", sessionID: "sess-ancient", role: "user" } as any,
        parts: [
          {
            id: "p1",
            sessionID: "sess-ancient",
            messageID: "m1",
            type: "file",
            mime: "image/png",
            filename: "old-chat.png",
            url: TINY_PNG_DATA_URL,
          },
        ] as any[],
      },
    ];

    await hooks["experimental.chat.messages.transform"]!({}, { messages });
    assert.equal(calls.length, 0);
    assert.equal(messages[0].parts[0].type, "text");
    assert.ok(messages[0].parts[0].text.includes("stripped by /strip-images"));
  });
});

function createSolidBmp(width: number, height: number): Buffer {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowStride * height;
  const fileSize = 54 + pixelBytes;
  const buf = Buffer.alloc(fileSize);
  buf.write("BM", 0);
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14); // BITMAPINFOHEADER
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // 24-bit RGB
  buf.writeUInt32LE(pixelBytes, 34);
  buf.fill(0x88, 54);
  return buf;
}

describe("image resolution downscaling", () => {
  it("downscales oversized images to maxImageDimension on macOS", async (t) => {
    if (process.platform !== "darwin") {
      t.skip("Uses built-in macOS sips");
      return;
    }
    const bmp = createSolidBmp(2400, 1600);
    const base64 = bmp.toString("base64");
    const result = await resizeImageIfNeeded(
      {
        mime: "image/bmp",
        base64,
        dataUrl: `data:image/bmp;base64,${base64}`,
        sizeBytes: bmp.byteLength,
      },
      { maxDimension: 1280, quality: 85, convertLargePngToJpeg: false },
    );
    assert.equal(result.resized, true);
    assert.equal(result.originalWidth, 2400);
    assert.equal(result.originalHeight, 1600);
    assert.ok((result.newWidth ?? 0) <= 1280);
    assert.ok((result.newHeight ?? 0) <= 1280);
    assert.ok(result.sizeBytes < bmp.byteLength);
  });

  it("skips resizing when maxDimension is 0", async () => {
    const bmp = createSolidBmp(2000, 1000);
    const base64 = bmp.toString("base64");
    const result = await resizeImageIfNeeded(
      {
        mime: "image/bmp",
        base64,
        dataUrl: `data:image/bmp;base64,${base64}`,
        sizeBytes: bmp.byteLength,
      },
      { maxDimension: 0 },
    );
    assert.equal(result.resized, false);
  });
});

describe("OpenCode v2 native plugin definition", () => {
  it("exports id + setup and intercepts media parts, tool-result files, and registers tools & /strip-images", async () => {
    const { fetchImpl, calls } = createMockFetch("A settings panel showing dark mode enabled.");
    const v2 = createVisionBridgeV2Plugin({ fetchImpl, env: {} });
    assert.equal(v2.id, "opencode-vision-bridge");
    assert.equal(typeof v2.setup, "function");

    const tools = new Map<string, any>();
    const commands = new Map<string, any>();
    const sessionHooks = new Map<string, (e: any) => Promise<void>>();
    const toolHooks = new Map<string, (e: any) => Promise<void>>();

    const ctx = {
      options: {
        provider: "openai",
        baseURL: "http://localhost:11434/v1",
        model: "qwen2.5vl:7b",
      },
      location: { directory: "/tmp/test-project" },
      tool: {
        transform: async (cb: any) => cb({ add: (t: any) => tools.set(t.name, t) }),
        hook: async (name: string, cb: any) => toolHooks.set(name, cb),
      },
      command: {
        transform: async (cb: any) => cb({ add: (c: any) => commands.set(c.name, c) }),
      },
      session: {
        hook: async (name: string, cb: any) => sessionHooks.set(name, cb),
      },
    };

    await v2.setup(ctx);

    assert.ok(tools.has("vision_ask"));
    assert.ok(tools.has("vision_list_images"));
    assert.ok(tools.has("vision_strip_images"));
    assert.ok(commands.has("strip-images"));

    const event = {
      sessionID: "v2-sess-1",
      system: [],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What is shown?" },
            {
              type: "media",
              filename: "settings.png",
              media: {
                source: {
                  type: "base64",
                  data: TINY_PNG_BASE64,
                  mediaType: "image/png",
                },
              },
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              output: {
                type: "content",
                value: [
                  { type: "text", text: "MCP screenshot:" },
                  {
                    type: "file",
                    uri: TINY_PNG_DATA_URL,
                    mime: "image/png",
                    name: "mcp.png",
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    await sessionHooks.get("context")!(event);

    // Media part replaced with text summary
    assert.equal(event.messages[0].content[1].type, "text");
    assert.ok(event.messages[0].content[1].text.includes("dark mode enabled"));
    // MCP tool-result file part replaced with text summary (deduplicated -> 1 vision call!)
    const toolItems = (event.messages[1].content[0] as any).output.value;
    assert.equal(toolItems[1].type, "text");
    assert.ok(toolItems[1].text.includes("img_1"));
    assert.equal(calls.length, 1);
    // System hint injected
    assert.equal(event.system.length, 1);
  });
});
