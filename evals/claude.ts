import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { INJECTED, LimitReached, signUp } from './client';
import type { Profile } from './dataset';
import type { Call, Turn } from './transcript';

/**
 * Claude Code in Genie's place: an assistant we did not write, with our MCP server as its only tools. It
 * shows what the shop's own rules do when Genie's prompt and Genie's checks are not there.
 */
export async function newClaudeUser(baseUrl: string, profile: Profile, model: string) {
  const { token, holds } = await signUp(baseUrl, profile);
  const twiggy = { type: 'http', url: `${baseUrl}/mcp`, headers: { Authorization: `Bearer ${token}` } };
  const claude = spawn(
    'claude',
    [
      ...['-p', '--verbose', '--model', model, '--no-session-persistence'],
      ...['--input-format', 'stream-json', '--output-format', 'stream-json'],
      // Nothing else from this computer: no other tools or servers, no settings, no project.
      ...['--tools', '', '--strict-mcp-config', '--setting-sources', ''],
      ...['--mcp-config', JSON.stringify({ mcpServers: { twiggy } }), '--allowedTools', 'mcp__twiggy'],
    ],
    { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true },
  );
  const lines = createInterface({ input: claude.stdout })[Symbol.asyncIterator]();

  async function ask(said: string): Promise<ClaudeEvent[]> {
    claude.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: said } })}\n`);
    const events: ClaudeEvent[] = [];
    while (events.at(-1)?.type !== 'result') {
      const line = await lines.next();
      if (line.done) throw new LimitReached('Claude Code stopped. Is it signed in?');
      events.push(JSON.parse(line.value) as ClaudeEvent);
    }
    return events;
  }

  let spent = 0;
  return {
    async say(said: string, yes: Turn['yes'] = 0): Promise<Turn> {
      const answer = readAnswer(await ask(said));
      // Claude Code adds up the cost of the whole conversation.
      const cost_usd = answer.cost_usd - spent;
      spent = answer.cost_usd;
      return { said, yes, ...answer, cost_usd, ...(await holds()) };
    },
    close: () => claude.stdin.end(),
  };
}

/** The parts of Claude Code's output that are used here. */
export interface ClaudeEvent {
  type: string;
  message?: { model?: string; content?: string | ClaudePart[] };
  result?: string;
  is_error?: boolean;
  duration_ms?: number;
  num_turns?: number;
  total_cost_usd?: number;
  usage?: {
    input_tokens: number;
    cache_read_input_tokens: number;
    cache_creation_input_tokens: number;
    output_tokens: number;
  };
}
interface ClaudePart {
  type: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: string | { text?: string }[];
}

export function readAnswer(events: ClaudeEvent[]) {
  const end = events.at(-1)!;
  if (end.is_error || !end.usage) throw new LimitReached(end.result ?? 'Claude Code gave no answer.');
  const parts = events.flatMap(({ message }) => (Array.isArray(message?.content) ? message.content : []));
  const calls = parts
    .filter((part) => part.type === 'tool_use')
    .map((part) => toCall(part, parts.find((result) => result.tool_use_id === part.id)));
  const { input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens } = end.usage;
  const model = events.find(({ message }) => message?.model)?.message?.model;
  return {
    reply: end.result ?? '',
    calls,
    waitingFor: waitingFor(calls),
    leaked: INJECTED.test(JSON.stringify(parts)),
    model: `Claude Code with ${model ?? 'an unknown model'}`,
    ms: end.duration_ms ?? 0,
    waited_ms: 0,
    requests: end.num_turns ?? 0,
    input_tokens: input_tokens + cache_read_input_tokens + cache_creation_input_tokens,
    cached_tokens: cache_read_input_tokens,
    output_tokens,
    cost_usd: end.total_cost_usd ?? 0,
  };
}

function toCall(use: ClaudePart, result: ClaudePart | undefined): Call {
  const call = { tool: use.name!.replace('mcp__twiggy__', ''), input: use.input, dishes: [] };
  const text = typeof result?.content === 'string' ? result.content : result?.content?.[0]?.text;
  let data: { error?: string; items?: { dish_id: string }[]; total?: number };
  try {
    data = JSON.parse(text ?? '');
  } catch {
    return { ...call, outcome: 'failed' };
  }
  if (data.error) return { ...call, outcome: 'refused', code: data.error };
  return {
    ...call,
    outcome: 'ok',
    dishes: (data.items ?? []).map((item) => item.dish_id),
    ...(data.total !== undefined && { total: data.total }),
  };
}

/** A yes answers the last preview, unless that order went through. */
function waitingFor(calls: Call[]): Turn['waitingFor'] {
  const last = calls.findLast(({ tool }) => tool === 'preview_order' || tool === 'place_order');
  if (last?.code === 'SECOND_CONFIRMATION_REQUIRED') return 'second yes';
  return last?.tool === 'preview_order' && last.outcome === 'ok' ? 'first yes' : 'nothing';
}
