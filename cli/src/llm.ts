// Model calls for router and super.
// super uses OpenAI-compatible chat completions; router only supports System-1 decision models (jev / google).

export type RouterProtocol = "jev" | "google";

export interface ModelConfig {
  url: string;
  key: string;
  model: string;
  protocol?: RouterProtocol;
  reasoningEffort?: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  model?: string;
  source: "llm" | "acp" | "estimated";
}

export interface ChatResult {
  content: string;
  usage: TokenUsage | null;
  model: string;
  latencyMs: number;
}

export interface ChoiceResult {
  choice: string;
  probability: number;
  confidence: number;
  probabilities: Record<string, number>;
  usage?: TokenUsage | null;
  latencyMs?: number;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function normalizeUsage(
  raw: any,
  fallbackModel?: string,
  source: TokenUsage["source"] = "llm",
): TokenUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const input = Number(raw.inputTokens ?? raw.input_tokens ?? raw.prompt_tokens ?? raw.promptTokens ?? NaN);
  const output = Number(raw.outputTokens ?? raw.output_tokens ?? raw.completion_tokens ?? raw.completionTokens ?? NaN);
  if (!Number.isFinite(input) && !Number.isFinite(output)) return null;
  const inTok = Number.isFinite(input) ? Math.max(0, Math.round(input)) : 0;
  const outTok = Number.isFinite(output) ? Math.max(0, Math.round(output)) : 0;
  const cacheRead = Math.max(
    0,
    Math.round(
      Number(
        raw.cachedReadTokens ??
          raw.cache_read_tokens ??
          raw.cache_read_input_tokens ??
          raw.prompt_tokens_details?.cached_tokens ??
          0,
      ) || 0,
    ),
  );
  const cacheWrite = Math.max(
    0,
    Math.round(Number(raw.cachedWriteTokens ?? raw.cache_write_tokens ?? raw.cache_creation_input_tokens ?? 0) || 0),
  );
  const totalRaw = Number(raw.totalTokens ?? raw.total_tokens ?? NaN);
  const totalTokens = Number.isFinite(totalRaw) ? Math.max(0, Math.round(totalRaw)) : inTok + outTok;
  return {
    inputTokens: inTok,
    outputTokens: outTok,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    totalTokens,
    model: typeof raw.model === "string" && raw.model ? raw.model : fallbackModel,
    source,
  };
}

/** Returns null when no decision protocol applies (router disabled → everything goes to super). */
export function resolveRouterProtocol(url: string, model: string, explicit?: string): RouterProtocol | null {
  const norm = explicit?.trim().toLowerCase();
  if (norm) {
    if (norm === "openai") return null;
    if (norm === "jev" || norm === "systemone" || norm === "typesafe") return "jev";
    if (norm === "google" || norm === "gemini" || norm === "gemini-decision") return "google";
    throw new Error(`invalid BOBBER_ROUTER_PROTOCOL: ${explicit}`);
  }
  if (/\/decisions\/?$/i.test(url) || (/googleapis\.com/i.test(url) && /decision/i.test(model))) return "google";
  if (/\/systemone\/?$/i.test(url) || /(^|\/)jev\b/i.test(model)) return "jev";
  return null;
}

export function modelConfig(role: "router" | "super"): ModelConfig | null {
  const p = role === "router" ? "BOBBER_ROUTER" : "BOBBER_SUPER";
  const url = process.env[`${p}_URL`];
  const model = process.env[`${p}_MODEL`];
  if (!url || !model) return null;
  const cleanUrl = url.replace(/\/+$/, "");
  const protocol = role === "router" ? resolveRouterProtocol(cleanUrl, model, process.env.BOBBER_ROUTER_PROTOCOL) : undefined;
  if (role === "router" && !protocol) return null;
  const reasoningEffort = process.env[`${p}_REASONING_EFFORT`]?.trim() || undefined;
  return {
    url: cleanUrl,
    key: process.env[`${p}_KEY`] ?? "",
    model,
    ...(protocol ? { protocol } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

export async function chatWithUsage(
  cfg: ModelConfig,
  system: string,
  user: string,
  timeoutMs = 120_000,
): Promise<ChatResult> {
  const startedAt = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${cfg.url}/chat/completions`, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "content-type": "application/json",
        ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0,
        ...(cfg.reasoningEffort ? { reasoning_effort: cfg.reasoningEffort } : {}),
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`model HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data: any = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new Error("model returned no content");
    const model = typeof data?.model === "string" && data.model ? data.model : cfg.model;
    return {
      content,
      usage: normalizeUsage(data?.usage, model, "llm"),
      model,
      latencyMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function chat(cfg: ModelConfig, system: string, user: string, timeoutMs = 120_000): Promise<string> {
  const res = await chatWithUsage(cfg, system, user, timeoutMs);
  return res.content;
}

/**
 * Call a System-1 decision model (`jev` / `google`) with a closed-set `choice` question.
 */
export async function decideChoice(
  cfg: ModelConfig,
  state: string,
  instructions: string,
  criteria: Record<string, string>,
  timeoutMs = 60_000,
): Promise<ChoiceResult> {
  const proto = cfg.protocol ?? resolveRouterProtocol(cfg.url, cfg.model);
  let endpoint: string;
  if (proto === "google") {
    const base = cfg.url.replace(/\/openai\/?$/i, "").replace(/\/+$/, "");
    endpoint = /\/decisions$/i.test(base) ? base : `${base}/decisions`;
  } else if (proto === "jev") {
    const base = cfg.url.replace(/\/+$/, "");
    endpoint = /\/systemone$/i.test(base) ? base : `${base}/systemone`;
  } else {
    throw new Error("decideChoice requires jev or google protocol");
  }

  const questions = { next: { type: "choice", instructions, criteria } };
  const payload =
    proto === "google" ? { model: cfg.model, input: state, questions } : { model: cfg.model, state, questions };
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cfg.key) {
    if (proto === "google") headers["x-goog-api-key"] = cfg.key;
    else headers.authorization = `Bearer ${cfg.key}`;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      signal: ctrl.signal,
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`decision HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data: any = await res.json();
    const ans = data?.answers?.next ?? data?.data?.answers?.next;
    const choice = ans?.choice ?? ans?.selected;
    if (typeof choice !== "string" || !choice) throw new Error("decision model returned no choice");
    const probabilities: Record<string, number> =
      ans?.probabilities && typeof ans.probabilities === "object" ? ans.probabilities : {};
    const probability = Number(probabilities[choice] ?? 0);
    const confidence = Number(ans?.confidence ?? probability);
    return { choice, probability, confidence, probabilities };
  } finally {
    clearTimeout(timer);
  }
}

/** Parse the first JSON object in a model reply (tolerates code fences / surrounding text). */
export function parseJsonObject(text: string): any {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf("{");
  if (start < 0) throw new Error("no JSON object in reply");
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < body.length; i++) {
    const c = body[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return JSON.parse(body.slice(start, i + 1));
    }
  }
  throw new Error("unterminated JSON object in reply");
}
