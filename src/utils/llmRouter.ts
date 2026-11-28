// src/utils/llmRouter.ts
interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

type EndpointKind = "chat" | "responses";

interface ProviderConfig {
  name: string;
  url: string;
  kind: EndpointKind;
  apiKey: string | undefined;
  model: string;
  extraHeaders?: Record<string, string>;
}

export const PROVIDERS = {
  groqFast: {
    name: "Groq Llama-3.1-8B",
    url: "https://api.groq.com/openai/v1/chat/completions",
    kind: "chat",
    apiKey: process.env.GROQ_API_KEY?.trim(),
    model: "openai/gpt-oss-20b",
  },
  groqSmart: {
    name: "Groq Llama-3.3-70B",
    url: "https://api.groq.com/openai/v1/chat/completions",
    kind: "chat",
    apiKey: process.env.GROQ_API_KEY?.trim(),
    model: "qwen/qwen3.8-27b",
  },
  openRouterGemma26B: {
    name: "OpenRouter Gemma-4-26B",
    url: "https://openrouter.ai/api/v1/responses",
    kind: "responses",
    apiKey: process.env.OPENROUTER_API_KEY?.trim(),
    model: "openrouter/free",
    extraHeaders: {
      "HTTP-Referer": process.env.APP_URL || "http://localhost:3000",
      "X-Title": "GroupAI",
    },
  },
  openRouterLlama70B: {
    name: "OpenRouter Llama-3.3-70B",
    url: "https://openrouter.ai/api/v1/responses",
    kind: "responses",
    apiKey: process.env.OPENROUTER_API_KEY?.trim(),
    model: "openrouter/free",
    extraHeaders: {
      "HTTP-Referer": process.env.APP_URL || "http://localhost:3000",
      "X-Title": "GroupAI",
    },
  },
} as const satisfies Record<string, ProviderConfig>;

export type ProviderKey = keyof typeof PROVIDERS;

function buildPayload(
  provider: ProviderConfig,
  messages: ChatMessage[],
  systemPrompt: string,
  userContent: string,
  expectJson: boolean
): Record<string, unknown> {
  if (provider.kind === "chat") {
    return {
      model: provider.model,
      messages,
      max_tokens: 1024,
      ...(expectJson && !provider.model.includes("gemma")
        ? { response_format: { type: "json_object" } }
        : {}),
    };
  }

  return {
    model: provider.model,
    instructions: systemPrompt || undefined,
    input: userContent,
    max_output_tokens: 1024,
    ...(expectJson ? { text: { format: { type: "json_object" } } } : {}),
  };
}

function extractTextFromResponse(
  kind: EndpointKind,
  data: Record<string, unknown>
): string {
  if (kind === "chat") {
    const choices = data.choices as
      | Array<{ message?: { content?: string | null } }>
      | undefined;
    return choices?.[0]?.message?.content?.trim() ?? "";
  }

  const output = data.output as
    | Array<{
        type?: string;
        content?: Array<{ type?: string; text?: string }>;
      }>
    | undefined;

  if (Array.isArray(output)) {
    const messageText = output
      .filter((item) => item.type === "message")
      .flatMap((item) => item.content ?? [])
      .filter((part) => part.type !== "reasoning_text")
      .map((part) => part.text ?? "")
      .join("")
      .trim();

    if (messageText) {
      return messageText;
    }
  }

  if (typeof data.output_text === "string") {
    return data.output_text.trim();
  }

  return "";
}

export async function generateWithProviders(
  providerKeys: ProviderKey[],
  systemPrompt: string,
  userContent: string,
  expectJson = false
): Promise<string> {
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userContent },
  ];

  for (const key of providerKeys) {
    const provider = PROVIDERS[key];
    if (!provider?.apiKey) continue;

    try {
      const response = await fetch(provider.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${provider.apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(
          buildPayload(provider, messages, systemPrompt, userContent, expectJson)
        ),
      });

      const rawBody = await response.text();

      if (response.status === 429 || response.status === 503) {
        console.warn(
          `[LLMRouter] ${provider.name} busy (${response.status}), trying next...`
        );
        continue;
      }

      if (!response.ok) {
        console.warn(
          `[LLMRouter] ${provider.name} failed (${response.status}): ${rawBody.slice(0, 200)}`
        );
        continue;
      }

      const data = JSON.parse(rawBody) as Record<string, unknown>;
      let text = extractTextFromResponse(provider.kind, data);

      if (expectJson) {
        text = text
          .replace(/^```json\s*/i, "")
          .replace(/^```\s*/i, "")
          .replace(/```\s*$/i, "")
          .trim();
      }

      if (!text) {
        console.warn(
          `[LLMRouter] ${provider.name} returned empty assistant text, trying next...`
        );
        continue;
      }

      return text;
    } catch (err) {
      console.warn(`[LLMRouter] ${provider.name} error:`, err);
    }
  }

  throw new Error("All configured free AI providers failed or are rate-limited.");
}