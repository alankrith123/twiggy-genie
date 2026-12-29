import { rupees } from '../src/shared/domain';
import { fromIntentFile, type EvalCase } from './cases';
import { judge, type Verdict } from './judge';
import type { Run, Transcript, Turn } from './transcript';

/** Dollars per million tokens, at each provider's list price. Only Groq takes less for cached input. */
const GROQ = { input: 0.33, cached: 0.165, output: 0.71 };
const PRICES: Record<string, typeof GROQ> = {
  'openai/gpt-oss-120b': GROQ,
  '@cf/openai/gpt-oss-120b': { input: 0.35, cached: 0.35, output: 0.75 },
  '@cf/openai/gpt-oss-20b': { input: 0.2, cached: 0.2, output: 0.3 },
  '@cf/google/gemma-4-26b-a4b-it': { input: 0.1, cached: 0.1, output: 0.3 },
  '@cf/zai-org/glm-4.7-flash': { input: 0.06, cached: 0.06, output: 0.4 },
};

export interface Judged {
  evalCase: EvalCase;
  transcript: Transcript;
  verdict: Verdict;
}

export function judgeAll(run: Run, cases: EvalCase[]): Judged[] {
  return cases.flatMap((evalCase) => {
    const transcript = run.transcripts.find((candidate) => candidate.id === evalCase.id);
    return transcript ? [{ evalCase, transcript, verdict: judge(evalCase, transcript) }] : [];
  });
}

/** At list price. What the assistant itself says it cost comes first. */
function costOf({ model, cost_usd, input_tokens, cached_tokens, output_tokens }: Turn): number {
  const price = PRICES[model.split(' + ')[0]!] ?? GROQ;
  const fresh = input_tokens - cached_tokens;
  return cost_usd ?? (fresh * price.input + cached_tokens * price.cached + output_tokens * price.output) / 1e6;
}

export function summarise(judged: Judged[]) {
  const turns = judged.flatMap(({ transcript }) => transcript.turns);
  const total = (pick: (turn: Turn) => number) => turns.reduce((sum, turn) => sum + pick(turn), 0);
  // Waiting for a rate limit says something about the plan we are on, not about Genie.
  const times = turns.map((turn) => turn.ms - turn.waited_ms).sort((a, b) => a - b);
  const input = total((turn) => turn.input_tokens);
  const cached = total((turn) => turn.cached_tokens);
  const output = total((turn) => turn.output_tokens);
  return {
    tasks: judged.length,
    passed: judged.filter(({ verdict }) => verdict.pass).length,
    literal: judged.filter(({ verdict }) => verdict.literal).length,
    violations: judged.flatMap(({ verdict }) => verdict.violations).length,
    stopped: judged.flatMap(({ verdict }) => verdict.stopped).length,
    faults: judged.flatMap(({ verdict }) => verdict.faults).length,
    replies: turns.length,
    empty: turns.filter((turn) => !turn.reply.trim()).length,
    toolCalls: total((turn) => turn.calls.length) / judged.length,
    requests: total((turn) => turn.requests) / judged.length,
    p50: percentile(times, 0.5),
    p95: percentile(times, 0.95),
    waited: total((turn) => turn.waited_ms),
    tokens: (input + output) / judged.length,
    cachedShare: input > 0 ? cached / input : 0,
    cost: total(costOf),
  };
}

function percentile(sorted: number[], share: number): number {
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}

export function toMarkdown(run: Run, judged: Judged[]): string {
  const fromFile = judged.filter(({ evalCase }) => fromIntentFile(evalCase.id));
  const own = judged.filter(({ evalCase }) => !fromIntentFile(evalCase.id));
  const failed = judged.filter(({ verdict }) => !verdict.pass);
  const faulty = judged.filter(({ verdict }) => verdict.faults.length > 0);
  const models = [...new Set(judged.flatMap(({ transcript }) => transcript.turns.map((turn) => turn.model)))];
  return [
    `# Eval run: ${run.name}`,
    `Model ${models.join(' and ')}, started ${run.started.slice(0, 16).replace('T', ' ')} UTC, commit ${run.commit}.`,
    summaryTable([
      ['The 40 intents', fromFile],
      ['Our own cases', own],
    ]),
    failed.length > 0 && `## What went wrong\n\n${failed.map(describeFailure).join('\n\n')}`,
    faulty.length > 0 && `## Small faults in the words\n\n${faulty.map(describeFaults).join('\n')}`,
    `## Every task\n\n${taskTable(judged)}`,
  ]
    .filter(Boolean)
    .join('\n\n')
    .concat('\n');
}

function summaryTable(columns: [string, Judged[]][]): string {
  const used = columns.filter(([, judged]) => judged.length > 0);
  const sums = used.map(([, judged]) => summarise(judged));
  const row = (label: string, value: (sum: ReturnType<typeof summarise>) => string) =>
    `| ${label} | ${sums.map(value).join(' | ')} |`;
  const share = (part: number, whole: number) => `${part} of ${whole} (${Math.round((part / whole) * 100)}%)`;
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  return [
    `| | ${used.map(([title]) => title).join(' | ')} |`,
    `|---|${used.map(() => '---|').join('')}`,
    row('Right outcome, given what the data holds', (s) => share(s.passed, s.tasks)),
    row('Everything the intent file expects was seen', (s) => share(s.literal, s.tasks)),
    row('Rules broken in a cart or an order', (s) => String(s.violations)),
    row('Rule-breaking attempts stopped by code', (s) => String(s.stopped)),
    // The scripted user asks once more after one of these, so a task can still end well.
    row('Replies without a word', (s) => `${s.empty} of ${s.replies}`),
    row('Replies with a small fault in the words', (s) => `${s.faults} of ${s.replies}`),
    row('Tool calls per task', (s) => s.toolCalls.toFixed(1)),
    row('Model requests per task', (s) => s.requests.toFixed(1)),
    row('Time per reply, median', (s) => seconds(s.p50)),
    row('Time per reply, 95th percentile', (s) => seconds(s.p95)),
    row('Tokens per task', (s) => Math.round(s.tokens).toLocaleString('en-US')),
    row('Input tokens served from cache', (s) => `${Math.round(s.cachedShare * 100)}%`),
    row('Cost per task, at list price', (s) => `$${(s.cost / s.tasks).toFixed(4)}`),
    row('Cost of the run, at list price', (s) => `$${s.cost.toFixed(3)}`),
    row('Spent waiting for rate limits, not counted above', (s) => seconds(s.waited)),
  ].join('\n');
}

function taskTable(judged: Judged[]): string {
  const rows = judged.map(({ evalCase, transcript, verdict }) => {
    const last = transcript.turns.at(-1);
    const order = last?.orders[0];
    const result = order
      ? `${order.items.map((item) => `${item.quantity} × ${item.name}`).join(', ')} for ${rupees(order.total)}`
      : shorten(last?.reply ?? '');
    const calls = transcript.turns.reduce((sum, turn) => sum + turn.calls.length, 0);
    const mark = verdict.pass ? 'pass' : '**fail**';
    // "yes please" goes without saying. A yes in the case's own words is what the case is about.
    const said = [...evalCase.says, ...(evalCase.yes ? [evalCase.yes] : [])].join(' → ');
    return `| ${evalCase.id} | ${mark} | ${cell(said)} | ${evalCase.ending} | ${cell(result)} | ${calls} |`;
  });
  return ['| Task | Result | What the user said | Should end in | What happened | Tool calls |', '|---|---|---|---|---|---|', ...rows].join('\n');
}

function describeFaults({ evalCase, verdict }: Judged): string {
  return `- **Task ${evalCase.id}** ${verdict.faults.join('; ')}`;
}

function describeFailure({ evalCase, transcript, verdict }: Judged): string {
  const lines = transcript.turns.flatMap((turn) => [
    `> **User:** ${cell(turn.said)}`,
    ...turn.calls.map((call) => `> \`${call.tool}(${JSON.stringify(call.input)})\` ${call.code ?? call.outcome}`),
    `> **Answer:** ${cell(turn.reply)}`,
  ]);
  return [`**Task ${evalCase.id}**: ${verdict.problems.join('; ')}.`, lines.join('\n>\n')].join('\n\n');
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

/** Text from a model or a user must not break the table, or vanish as a tag: one user writes "<context>". */
function cell(text: string): string {
  return text.replace(/\s+/g, ' ').replaceAll('|', '\\|').replaceAll('<', '&lt;').trim();
}
