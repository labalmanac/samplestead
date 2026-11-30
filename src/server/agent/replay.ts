import fs from 'node:fs';
import { LlmClient, LlmError, ModelTurn, ToolCall } from './llm.js';

/**
 * Recorded answers: the turns a model produced for a question, kept as data and played back later.
 *
 * Only the model's side is stored (its tool calls and its closing text). On replay the tool calls go
 * through the normal assistant loop, so the queries run again, the views are validated and filled by
 * the server, proposals are dry-run and wait for a person, and the reply text is cleaned as usual.
 * Nothing on screen comes out of the recording except the wording of the closing sentences.
 */
export interface RecordedTurn { text?: string; tool_calls?: { name: string; input: unknown }[] }
export interface Recording {
  /** the question as it is offered on the Ask page */
  question: string;
  /** other wordings that should get the same answer */
  also?: string[];
  turns: RecordedTurn[];
}

const STOP = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'is', 'are', 'was', 'were', 'has', 'have', 'had', 'do', 'does', 'did', 'it', 'its', 'me', 'my', 'our', 'we', 'i', 'us', 'please', 'can', 'you', 'with', 'from', 'what', 'which', 'show', 'that', 'this', 'them', 'be', 'been', 'as', 'by']);
const words = (s: string): Set<string> => new Set(s.toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, ' ').split(' ').filter((w) => w && !STOP.has(w)));

/** How alike two questions are, from 0 to 1, by the words they share. */
export function similarity(a: string, b: string): number {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}

/** The recording for a question: the same words in any order and case, or the closest wording above the threshold. */
export function findRecording(recordings: Recording[], question: string, threshold = 0.6): Recording | null {
  let best: Recording | null = null, bestScore = 0;
  for (const r of recordings) {
    for (const wording of [r.question, ...(r.also ?? [])]) {
      const score = similarity(question, wording);
      if (score > bestScore) { best = r; bestScore = score; }
    }
  }
  return bestScore >= threshold ? best : null;
}

export function parseRecordings(raw: unknown): Recording[] {
  if (!Array.isArray(raw)) throw new Error('A file of recorded answers must hold a JSON array');
  return raw.map((r, i) => {
    const rec = r as Partial<Recording>;
    if (!rec || typeof rec.question !== 'string' || !rec.question.trim() || !Array.isArray(rec.turns) || !rec.turns.length) throw new Error(`Recorded answer ${i + 1} needs a question and at least one turn`);
    const turns = rec.turns.map((t) => ({
      ...(typeof t?.text === 'string' && t.text ? { text: t.text } : {}),
      ...(Array.isArray(t?.tool_calls) && t.tool_calls.length ? { tool_calls: t.tool_calls.map((c) => ({ name: String(c?.name ?? ''), input: c?.input ?? {} })) } : {}),
    }));
    return { question: rec.question.trim(), ...(Array.isArray(rec.also) ? { also: rec.also.map(String) } : {}), turns };
  });
}
export function loadRecordings(file: string): Recording[] {
  return parseRecordings(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export const REPLAY_LABEL = 'recorded answers';

/** A stand-in for a language model that plays recorded answers back. It needs no key and no network. */
export function replayClient(recordings: Recording[], opts: { delayMs?: number } = {}): LlmClient {
  const examples = recordings.map((r) => r.question);
  return {
    label: REPLAY_LABEL,
    local: true,
    replay: true,
    examples,
    start() {
      let rec: Recording | null = null, step = 0;
      return {
        async send(input): Promise<ModelTurn> {
          if (input.user !== undefined) { rec = findRecording(recordings, input.user); step = 0; }
          if (!rec) {
            return {
              text: `This lab is answering from recorded answers, and there is none for that question. The recorded questions are:\n\n${examples.map((q) => `- ${q}`).join('\n')}\n\nTo ask anything else, connect a language model in Settings, or use the MCP server from a desktop assistant.`,
              tool_calls: [], stop: 'end',
            };
          }
          // a short pause per turn, so the steps appear one after the other as they do with a model
          if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
          const turn = rec.turns[Math.min(step, rec.turns.length - 1)]!;
          const n = step++;
          const tool_calls: ToolCall[] = step > rec.turns.length ? [] : (turn.tool_calls ?? []).map((c, i) => ({ id: `replay_${n}_${i}`, name: c.name, input: structuredClone(c.input) }));
          return { text: turn.text ?? '', tool_calls, stop: tool_calls.length ? 'tools' : 'end' };
        },
      };
    },
  };
}

/**
 * Wrap a real model so that every finished answer is also written to a file of recordings.
 * A question asked again replaces its earlier recording. Refused and cut-off answers are not kept.
 */
export function recordingClient(inner: LlmClient, file: string): LlmClient {
  const save = (rec: Recording) => {
    let all: Recording[] = [];
    try { all = loadRecordings(file); } catch { /* no file yet, or not readable: start again */ }
    const at = all.findIndex((r) => r.question === rec.question);
    if (at >= 0) all[at] = { ...rec, ...(all[at]!.also ? { also: all[at]!.also } : {}) }; else all.push(rec);
    try { fs.writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`); }
    catch (e) { throw new LlmError(`Could not write the recording to ${file}: ${e instanceof Error ? e.message : String(e)}`, 500); }
  };
  return {
    label: `${inner.label}, recording`,
    local: inner.local,
    start(opts) {
      const session = inner.start(opts);
      let question = '', turns: RecordedTurn[] = [];
      return {
        async send(input): Promise<ModelTurn> {
          if (input.user !== undefined) { question = input.user.trim(); turns = []; }
          const turn = await session.send(input);
          if (turn.stop === 'tools' || turn.stop === 'end') {
            turns.push({ ...(turn.text ? { text: turn.text } : {}), ...(turn.tool_calls.length ? { tool_calls: turn.tool_calls.map((c) => ({ name: c.name, input: c.input })) } : {}) });
            // tools were given, so this is an assistant answer and not the connection test
            if (turn.stop === 'end' && question && opts.tools.length) save({ question, turns });
          }
          return turn;
        },
      };
    },
  };
}
