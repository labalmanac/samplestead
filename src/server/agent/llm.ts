import Anthropic from '@anthropic-ai/sdk';
import { DB } from '../db.js';
import { getSetting } from '../auth.js';

/**
 * A small provider-neutral layer: one conversation ("session") that takes user text or tool results
 * and returns text plus tool calls. Three providers:
 *  - anthropic: the official SDK
 *  - openai_compatible: any server speaking the chat-completions protocol, which covers Ollama,
 *    llama.cpp, vLLM and LM Studio, so the whole app can run with no data leaving the machine
 *  - mock: a scripted model for tests
 * A fourth client, in replay.ts, plays recorded answers back for the demo lab.
 */

export interface ToolDef { name: string; description: string; input_schema: Record<string, unknown> }
export interface ToolCall { id: string; name: string; input: unknown; parse_error?: string }
export interface ToolResult { id: string; content: string; is_error?: boolean }
export interface ModelTurn { text: string; tool_calls: ToolCall[]; stop: 'end' | 'tools' | 'refusal' | 'max_tokens'; served_by?: string }
export interface HistoryTurn { role: 'user' | 'assistant'; text: string }
export interface SessionInput { user?: string; tool_results?: ToolResult[] }

export interface LlmSession { send(input: SessionInput): Promise<ModelTurn> }
export interface LlmClient {
  readonly label: string;
  readonly local: boolean;
  /** set by the client that plays recorded answers back instead of calling a model */
  readonly replay?: boolean;
  /** the questions a replay client has answers for */
  readonly examples?: string[];
  start(opts: { system: string; context: string; tools: ToolDef[]; history?: HistoryTurn[] }): LlmSession;
}

export interface LlmConfig {
  provider: 'none' | 'anthropic' | 'openai_compatible';
  model: string;
  base_url: string;
  api_key: string;
  effort: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** let the API re-run a declined request on a fallback model (Anthropic only) */
  fallbacks: boolean;
}
export const DEFAULT_LLM: LlmConfig = { provider: 'none', model: '', base_url: '', api_key: '', effort: '', fallbacks: true };
export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';
export const OLLAMA_BASE_URL = 'http://localhost:11434/v1';

export class LlmError extends Error {
  constructor(message: string, public status = 502) { super(message); }
}

/** Settings saved in the app win. Environment variables fill in what is not set there. */
export function loadLlmConfig(db: DB): LlmConfig {
  const saved = getSetting<Partial<LlmConfig>>(db, 'llm', {});
  const env = process.env;
  const cfg: LlmConfig = { ...DEFAULT_LLM, ...saved };
  if (cfg.provider === 'none') {
    const p = env.SAMPLESTEAD_LLM_PROVIDER;
    if (p === 'anthropic' || p === 'openai_compatible') cfg.provider = p;
    else if (p === 'ollama') { cfg.provider = 'openai_compatible'; cfg.base_url = cfg.base_url || OLLAMA_BASE_URL; }
    if (cfg.provider !== 'none') {
      cfg.model = cfg.model || env.SAMPLESTEAD_LLM_MODEL || '';
      cfg.base_url = cfg.base_url || env.SAMPLESTEAD_LLM_BASE_URL || '';
      cfg.api_key = cfg.api_key || env.SAMPLESTEAD_LLM_API_KEY || '';
    }
  }
  if (cfg.provider === 'anthropic' && !cfg.model) cfg.model = DEFAULT_ANTHROPIC_MODEL;
  return cfg;
}

export function isLocalUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h.endsWith('.local') || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
  } catch { return false; }
}

export function makeClient(cfg: LlmConfig): LlmClient | null {
  if (cfg.provider === 'anthropic') return new AnthropicClient(cfg);
  if (cfg.provider === 'openai_compatible') {
    if (!cfg.base_url || !cfg.model) return null;
    return new OpenAiCompatibleClient(cfg);
  }
  return null;
}

/* ───────────────────────── Anthropic ───────────────────────── */

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

class AnthropicClient implements LlmClient {
  readonly label: string;
  readonly local = false;
  private client: Anthropic;
  constructor(private cfg: LlmConfig) {
    this.label = `Anthropic ${cfg.model}`;
    // With no key saved, the SDK resolves credentials from the environment (ANTHROPIC_API_KEY and friends).
    this.client = new Anthropic({ ...(cfg.api_key ? { apiKey: cfg.api_key } : {}), ...(cfg.base_url ? { baseURL: cfg.base_url } : {}), maxRetries: 2, timeout: 180_000 });
  }
  start(opts: { system: string; context: string; tools: ToolDef[]; history?: HistoryTurn[] }): LlmSession {
    const { cfg, client } = this;
    const messages: Anthropic.Beta.BetaMessageParam[] = (opts.history ?? []).map((h) => ({ role: h.role, content: h.text }));
    const tools: Anthropic.Beta.BetaTool[] = opts.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as Anthropic.Beta.BetaTool['input_schema'] }));
    // Stable instructions first with a cache breakpoint; the lab context changes and comes after it.
    const system: Anthropic.Beta.BetaTextBlockParam[] = [
      { type: 'text', text: opts.system, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: opts.context },
    ];
    return {
      async send(input: SessionInput): Promise<ModelTurn> {
        if (input.tool_results?.length) {
          // all results of one turn go back in a single user message
          messages.push({ role: 'user', content: input.tool_results.map((r) => ({ type: 'tool_result' as const, tool_use_id: r.id, content: r.content, ...(r.is_error ? { is_error: true } : {}) })) });
        } else if (input.user !== undefined) {
          messages.push({ role: 'user', content: input.user });
        }
        let response: Anthropic.Beta.BetaMessage;
        try {
          response = await client.beta.messages.create({
            model: cfg.model,
            max_tokens: 16000,
            system,
            tools,
            messages,
            ...(cfg.effort ? { output_config: { effort: cfg.effort } } : {}),
            ...(cfg.fallbacks && !cfg.base_url ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
          });
        } catch (e) {
          if (e instanceof Anthropic.AuthenticationError) throw new LlmError('The Anthropic API key was rejected. Check it in Settings', 502);
          if (e instanceof Anthropic.NotFoundError) throw new LlmError(`Model "${cfg.model}" was not found. Check the model name in Settings`, 502);
          if (e instanceof Anthropic.RateLimitError) throw new LlmError('The model is rate limited right now. Try again in a moment', 429);
          if (e instanceof Anthropic.APIError) throw new LlmError(`The model returned an error (${e.status ?? 'no status'}): ${e.message}`.slice(0, 400), 502);
          if (e instanceof Anthropic.APIConnectionError) throw new LlmError('Could not reach the Anthropic API. Check the network connection', 502);
          throw new LlmError(`Could not reach the model: ${e instanceof Error ? e.message : String(e)}`.slice(0, 400), 502);
        }
        // keep the full content, thinking blocks included, so the next request replays it unchanged
        messages.push({ role: 'assistant', content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
        const text = response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
        if (response.stop_reason === 'refusal') return { text, tool_calls: [], stop: 'refusal', served_by: response.model };
        const tool_calls: ToolCall[] = response.content
          .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
          .map((b) => ({ id: b.id, name: b.name, input: b.input }));
        if (response.stop_reason === 'max_tokens') return { text, tool_calls: [], stop: 'max_tokens', served_by: response.model };
        return { text, tool_calls, stop: tool_calls.length ? 'tools' : 'end', served_by: response.model };
      },
    };
  }
}

/* ───────────────────────── OpenAI-compatible (Ollama and other local servers) ───────────────────────── */

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

class OpenAiCompatibleClient implements LlmClient {
  readonly label: string;
  readonly local: boolean;
  constructor(private cfg: LlmConfig) {
    this.local = isLocalUrl(cfg.base_url);
    this.label = `${cfg.model} at ${safeHost(cfg.base_url)}`;
  }
  start(opts: { system: string; context: string; tools: ToolDef[]; history?: HistoryTurn[] }): LlmSession {
    const { cfg } = this;
    const messages: ChatMessage[] = [
      { role: 'system', content: `${opts.system}\n\n${opts.context}` },
      ...(opts.history ?? []).map((h) => ({ role: h.role, content: h.text }) as ChatMessage),
    ];
    const tools = opts.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
    const url = `${cfg.base_url.replace(/\/+$/, '')}/chat/completions`;
    return {
      async send(input: SessionInput): Promise<ModelTurn> {
        if (input.tool_results?.length) for (const r of input.tool_results) messages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
        else if (input.user !== undefined) messages.push({ role: 'user', content: input.user });
        let res: Response;
        try {
          res = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(cfg.api_key ? { authorization: `Bearer ${cfg.api_key}` } : {}) },
            body: JSON.stringify({ model: cfg.model, messages, tools, tool_choice: 'auto', temperature: 0, stream: false }),
            signal: AbortSignal.timeout(300_000),
          });
        } catch (e) {
          throw new LlmError(`Could not reach the model server at ${safeHost(cfg.base_url)}. Is it running? (${e instanceof Error ? e.message : String(e)})`.slice(0, 300), 502);
        }
        if (!res.ok) {
          const body = (await res.text().catch(() => '')).slice(0, 300);
          throw new LlmError(`The model server answered ${res.status}. ${body}`, 502);
        }
        const data = (await res.json()) as { choices?: { message?: ChatMessage; finish_reason?: string }[] };
        const choice = data.choices?.[0];
        const msg = choice?.message;
        if (!msg) throw new LlmError('The model server sent an empty answer', 502);
        const calls = (msg.tool_calls ?? []).map((c, i) => ({ ...c, id: c.id || `call_${messages.length}_${i}` }));
        messages.push({ role: 'assistant', content: msg.content ?? '', ...(calls.length ? { tool_calls: calls } : {}) });
        const tool_calls: ToolCall[] = calls.map((c) => {
          const raw = c.function?.arguments;
          if (raw && typeof raw === 'object') return { id: c.id, name: c.function.name, input: raw };
          try { return { id: c.id, name: c.function.name, input: JSON.parse(raw || '{}') }; }
          catch { return { id: c.id, name: c.function.name, input: {}, parse_error: 'The tool arguments were not valid JSON' }; }
        });
        // some local models wrap their reasoning in think tags; it is not part of the answer
        const text = String(msg.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
        if (choice?.finish_reason === 'length' && !tool_calls.length) return { text, tool_calls: [], stop: 'max_tokens' };
        return { text, tool_calls, stop: tool_calls.length ? 'tools' : 'end' };
      },
    };
  }
}

function safeHost(url: string): string {
  try { return new URL(url).host; } catch { return 'the configured address'; }
}

/* ───────────────────────── mock, for tests ───────────────────────── */

export type MockScript = (state: { step: number; user: string; lastResults: ToolResult[]; history: HistoryTurn[]; system: string; context: string }) => Omit<ModelTurn, 'stop'> & { stop?: ModelTurn['stop'] };

export function mockClient(script: MockScript): LlmClient {
  return {
    label: 'mock model',
    local: true,
    start(opts) {
      let step = 0, user = '';
      return {
        async send(input) {
          if (input.user !== undefined) user = input.user;
          const out = script({ step: step++, user, lastResults: input.tool_results ?? [], history: opts.history ?? [], system: opts.system, context: opts.context });
          return { ...out, stop: out.stop ?? (out.tool_calls.length ? 'tools' : 'end') };
        },
      };
    },
  };
}
