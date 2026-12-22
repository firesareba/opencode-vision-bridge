import { getConfigIssue } from "./config.js";
/**
 * Joins an API base URL and endpoint path safely.
 */
function joinUrl(baseURL, pathSuffix) {
    const base = baseURL.replace(/\/+$/, "");
    const suffix = pathSuffix.startsWith("/") ? pathSuffix : `/${pathSuffix}`;
    if (base.endsWith("/v1") && suffix.startsWith("/v1/")) {
        return `${base}${suffix.slice(3)}`;
    }
    return `${base}${suffix}`;
}
function createAbortSignal(timeoutMs, externalSignal) {
    const controller = new AbortController();
    const timer = setTimeout(() => {
        controller.abort(new Error(`Vision model request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const onExternalAbort = () => {
        controller.abort(externalSignal?.reason ?? new Error("Vision request aborted"));
    };
    if (externalSignal) {
        if (externalSignal.aborted) {
            onExternalAbort();
        }
        else {
            externalSignal.addEventListener("abort", onExternalAbort, { once: true });
        }
    }
    return {
        signal: controller.signal,
        cleanup: () => {
            clearTimeout(timer);
            externalSignal?.removeEventListener("abort", onExternalAbort);
        },
    };
}
function sleepWithSignal(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(signal.reason ?? new Error("Aborted"));
            return;
        }
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason ?? new Error("Aborted"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
    });
}
async function fetchWithRetry(fetchImpl, url, init, signal, maxRetries = 2) {
    let lastResponse;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const response = await fetchImpl(url, init);
        if (response.status !== 429 && response.status !== 503) {
            return response;
        }
        lastResponse = response;
        if (attempt < maxRetries) {
            const delayMs = 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
            await sleepWithSignal(delayMs, signal);
        }
    }
    return lastResponse;
}
/**
 * Calls a dedicated vision model with ONLY the images and the prompt.
 * Never includes OpenCode's system prompt, MCP servers, tools, or chat history.
 */
export async function callVisionModel(config, input, fetchImpl = fetch) {
    const issue = getConfigIssue(config);
    if (issue) {
        throw new Error(issue);
    }
    if (input.images.length === 0) {
        throw new Error("callVisionModel requires at least one image.");
    }
    const { signal, cleanup } = createAbortSignal(config.timeoutMs, input.signal);
    try {
        switch (config.provider) {
            case "anthropic":
                return await callAnthropic(config, input, signal, fetchImpl);
            case "gemini":
                return await callGemini(config, input, signal, fetchImpl);
            case "openai":
            default:
                return await callOpenAICompatible(config, input, signal, fetchImpl);
        }
    }
    finally {
        cleanup();
    }
}
async function callOpenAICompatible(config, input, signal, fetchImpl) {
    const url = joinUrl(config.baseURL, "/chat/completions");
    const detail = input.detail ?? config.detail;
    const userContent = [
        { type: "text", text: input.prompt },
        ...input.images.map((img) => ({
            type: "image_url",
            image_url: {
                url: img.dataUrl,
                ...(detail ? { detail } : {}),
            },
        })),
    ];
    const messages = [];
    if (config.visionSystemPrompt.trim().length > 0) {
        messages.push({ role: "system", content: config.visionSystemPrompt.trim() });
    }
    messages.push({ role: "user", content: userContent });
    const headers = {
        "content-type": "application/json",
        ...(config.headers ?? {}),
    };
    if (config.apiKey) {
        headers.authorization = `Bearer ${config.apiKey}`;
    }
    const response = await fetchWithRetry(fetchImpl, url, {
        method: "POST",
        headers,
        signal,
        body: JSON.stringify({
            model: config.model,
            messages,
            max_tokens: config.maxTokens,
            temperature: config.temperature,
        }),
    }, signal);
    if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`Vision model request failed (${response.status} ${response.statusText}): ${body.slice(0, 500)}`);
    }
    const data = (await response.json());
    const content = data.choices?.[0]?.message?.content;
    const text = typeof content === "string"
        ? content
        : Array.isArray(content)
            ? content
                .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
                .join("")
            : "";
    if (!text.trim()) {
        throw new Error("Vision model returned an empty response.");
    }
    return {
        text: text.trim(),
        model: data.model ?? config.model,
        provider: "openai",
        usage: data.usage
            ? {
                inputTokens: data.usage.prompt_tokens,
                outputTokens: data.usage.completion_tokens,
                totalTokens: data.usage.total_tokens,
            }
            : undefined,
    };
}
async function callAnthropic(config, input, signal, fetchImpl) {
    const url = joinUrl(config.baseURL, "/v1/messages");
    const content = [
        ...input.images.map((img) => ({
            type: "image",
            source: {
                type: "base64",
                media_type: img.mime,
                data: img.base64,
            },
        })),
        { type: "text", text: input.prompt },
    ];
    const payload = {
        model: config.model,
        max_tokens: config.maxTokens,
        temperature: config.temperature,
        messages: [{ role: "user", content }],
    };
    if (config.visionSystemPrompt.trim().length > 0) {
        payload.system = config.visionSystemPrompt.trim();
    }
    const headers = {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        ...(config.headers ?? {}),
    };
    if (config.apiKey) {
        headers["x-api-key"] = config.apiKey;
    }
    const response = await fetchWithRetry(fetchImpl, url, {
        method: "POST",
        headers,
        signal,
        body: JSON.stringify(payload),
    }, signal);
    if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`Anthropic vision request failed (${response.status} ${response.statusText}): ${body.slice(0, 500)}`);
    }
    const data = (await response.json());
    const text = (data.content ?? [])
        .filter((block) => block.type === "text" && typeof block.text === "string")
        .map((block) => block.text ?? "")
        .join("\n")
        .trim();
    if (!text) {
        throw new Error("Anthropic vision model returned an empty response.");
    }
    return {
        text,
        model: data.model ?? config.model,
        provider: "anthropic",
        usage: data.usage
            ? {
                inputTokens: data.usage.input_tokens,
                outputTokens: data.usage.output_tokens,
                totalTokens: (data.usage.input_tokens ?? 0) + (data.usage.output_tokens ?? 0),
            }
            : undefined,
    };
}
async function callGemini(config, input, signal, fetchImpl) {
    const encodedModel = encodeURIComponent(config.model);
    const baseEndpoint = joinUrl(config.baseURL, `/v1beta/models/${encodedModel}:generateContent`);
    const url = config.apiKey
        ? `${baseEndpoint}?key=${encodeURIComponent(config.apiKey)}`
        : baseEndpoint;
    const parts = [
        ...input.images.map((img) => ({
            inline_data: {
                mime_type: img.mime,
                data: img.base64,
            },
        })),
        { text: input.prompt },
    ];
    const payload = {
        contents: [{ role: "user", parts }],
        generationConfig: {
            maxOutputTokens: config.maxTokens,
            temperature: config.temperature,
        },
    };
    if (config.visionSystemPrompt.trim().length > 0) {
        payload.systemInstruction = {
            parts: [{ text: config.visionSystemPrompt.trim() }],
        };
    }
    const response = await fetchWithRetry(fetchImpl, url, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            ...(config.headers ?? {}),
        },
        signal,
        body: JSON.stringify(payload),
    }, signal);
    if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`Gemini vision request failed (${response.status} ${response.statusText}): ${body.slice(0, 500)}`);
    }
    const data = (await response.json());
    const text = (data.candidates?.[0]?.content?.parts ?? [])
        .map((p) => p.text ?? "")
        .join("")
        .trim();
    if (!text) {
        throw new Error("Gemini vision model returned an empty response.");
    }
    return {
        text,
        model: data.modelVersion ?? config.model,
        provider: "gemini",
        usage: data.usageMetadata
            ? {
                inputTokens: data.usageMetadata.promptTokenCount,
                outputTokens: data.usageMetadata.candidatesTokenCount,
                totalTokens: data.usageMetadata.totalTokenCount,
            }
            : undefined,
    };
}
//# sourceMappingURL=vision-client.js.map