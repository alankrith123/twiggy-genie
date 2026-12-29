import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { cases, casesFor, type EvalCase } from './cases';
import { newClaudeUser } from './claude';
import { LimitReached, newUser, play } from './client';
import { judge } from './judge';
import { judgeAll, summarise, toMarkdown } from './report';
import type { Run, Transcript } from './transcript';

/**
 * Runs the intents end to end against a running server: `npm run evals -- --name my-run`.
 * Every finished task is saved, so a run that hits a daily limit goes on later with the same command.
 */

const { values: options } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    /** Results go to evals/results/<name>.json and .md. */
    name: { type: 'string', default: 'latest' },
    /** Only these tasks: 1,2,above-2000 */
    only: { type: 'string' },
    /** Only the tasks that need the dishes of evals/plant.ts in the database. Without it, all the others. */
    planted: { type: 'boolean', default: false },
    /** Claude Code orders instead of Genie, with this model: haiku */
    claude: { type: 'string' },
    /** Start over instead of going on. */
    fresh: { type: 'boolean', default: false },
    /** Judge the saved transcripts again. Costs nothing. */
    report: { type: 'boolean', default: false },
    /** Conversations at a time. Keep it at 1 on a free plan. */
    parallel: { type: 'string', default: '1' },
  },
});

const file = `evals/results/${options.name}.json`;
const wanted = options.only?.split(',').map((id) => id.trim());
const { selected, note } = casesFor(wanted, options.planted);

const run: Run =
  existsSync(file) && !options.fresh
    ? (JSON.parse(readFileSync(file, 'utf8')) as Run)
    : { name: options.name, started: new Date().toISOString(), commit: currentCommit(), transcripts: [] };

if (!options.report) await runAll();
const judged = judgeAll(run, cases);
if (judged.length === 0) {
  console.log('Nothing has been run yet.');
} else {
  writeFileSync(file.replace(/json$/, 'md'), toMarkdown(run, judged));
  const { tasks, passed, violations } = summarise(judged);
  console.log(`\n${passed} of ${tasks} right, ${violations} broken rules. Report: ${file.replace(/json$/, 'md')}`);
}

async function runAll(): Promise<void> {
  mkdirSync('evals/results', { recursive: true });
  if (note) console.log(note);
  const done = new Set(run.transcripts.map((transcript) => transcript.id));
  const queue = selected.filter((evalCase) => !done.has(evalCase.id));
  if (done.size > 0) console.log(`${done.size} tasks are done already, ${queue.length} to go.`);

  async function worker() {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        const transcript = await converse(next);
        run.transcripts.push(transcript);
        writeFileSync(file, `${JSON.stringify(run, null, 1)}\n`);
        printLine(next, transcript);
      } catch (error) {
        if (!(error instanceof LimitReached)) throw error;
        console.log(`\nStopped at task ${next.id}: "${error.message}" Run the same command later to go on.`);
        queue.length = 0;
      }
    }
  }
  await Promise.all(Array.from({ length: Number(options.parallel) }, worker));
}

async function converse(evalCase: EvalCase): Promise<Transcript> {
  if (!options.claude) return play(evalCase, await newUser(options.url, evalCase.profile));
  const { say, close } = await newClaudeUser(options.url, evalCase.profile, options.claude);
  return play(evalCase, say).finally(close);
}

function printLine(evalCase: EvalCase, transcript: Transcript) {
  const { pass, problems } = judge(evalCase, transcript);
  const calls = transcript.turns.reduce((sum, turn) => sum + turn.calls.length, 0);
  const seconds = transcript.turns.reduce((sum, turn) => sum + turn.ms - turn.waited_ms, 0) / 1000;
  const what = evalCase.says[0]!.slice(0, 60);
  console.log(
    `${pass ? 'pass' : 'FAIL'}  ${evalCase.id.padEnd(19)} ${String(calls).padStart(2)} calls ${seconds.toFixed(1).padStart(5)} s  ${what}` +
      (pass ? '' : `\n      ${problems.join('; ')}`),
  );
}

function currentCommit(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}
