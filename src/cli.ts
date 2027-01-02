#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ADAPTERS } from './adapters/index.ts';
import { TraceError } from './check.ts';
import { draft, listUnsettled } from './draft.ts';
import { load, stamp } from './load.ts';
import type { Loaded, LoadOptions } from './load.ts';
import { exportPage } from './page.ts';
import { sampleTrace } from './sample.ts';
import { serve } from './server.ts';
import { show } from './show.ts';
import type { Annotations, SwarmTrace } from './trace.ts';

const HELP = `Eosin: visualize and investigate agent swarms.

It shows what AI agents did, from a thousand sessions down to a single turn.

Usage
  eosin demo                          look at an invented swarm of a thousand agents
  eosin open <files or folders>       turn recordings into a swarm trace and look at it
  eosin build <files or folders>      write the swarm trace to a file
  eosin links <files or trace>        list links the recordings leave open, with -o write them to an annotations file
  eosin show <files or trace>         print sessions and turns as text
  eosin check <trace>                 say what is wrong with a trace or its annotations
  eosin export <files or trace>       write one HTML page that holds the viewer and the trace

Options
  -a, --annotations <file>   add names, groups, messages, links and violations from a JSON file
  -o, --out <file>           where build, export and links write (trace.swarm.json, trace.html)
      --title <text>         title of the trace
      --format <id>          do not guess the format: ${ADAPTERS.map(a => a.id).join(', ')}
      --redact <file>        blank out every word listed in this file, one per line
      --max-text <n>         cut each text of a turn after n characters (4000)
  -w, --watch                with open: show new turns as the files grow
      --port <n>             with open and demo: port on this computer (4747)
      --no-browser           with open and demo: only print the address
      --session <name>       with show: list the turns of one session
      --turn <n>             with show and --session: print one turn in full
      --search <text>        with show: find turns that contain a text
      --json                 with show: print the trace as JSON

Reads
${ADAPTERS.map(a => `  ${a.id.padEnd(8)}${a.reads}`).join('\n')}

The map shows only links that the recordings state or that you confirm.
Eosin does not look for violations. You or an agent mark them in the annotations file.`;

const WATCH_MS = 1500;

function summary({ trace, found, unknown }: Loaded): string {
  const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`;
  const turns = trace.sessions.reduce((n, s) => n + s.turns.length, 0), failed = trace.sessions.reduce((n, s) => n + s.turns.filter(t => t.failed).length, 0);
  return [
    `${trace.title}: ${plural(trace.sessions.length, 'session')}, ${plural(turns, 'turn')}, ${plural(trace.messages.length, 'message')}, ${plural(failed, 'failed tool call')}, ${plural(trace.violations.length, 'violation')}`,
    ...Object.entries(found).map(([id, n]) => `  ${id}: ${plural(n, 'session')}`),
    ...(unknown.length ? [`  skipped ${plural(unknown.length, 'file')} in no known format: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ' …' : ''}`] : []),
    ...(trace.unsettled?.length ? [`  ${plural(trace.unsettled.length, 'link')} could not be settled and ${trace.unsettled.length === 1 ? 'is' : 'are'} not on the map. List them: eosin links`] : []),
    ...(trace.violations.length ? [] : ['  No violations are marked. Eosin does not look for them: add your own with --annotations.']),
  ].join('\n');
}

function openBrowser(url: string) {
  const [command, ...args] = { darwin: ['open'], win32: ['cmd', '/c', 'start', ''] }[process.platform as string] ?? ['xdg-open'];
  spawn(command!, [...args, url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

async function main() {
  const { values: v, positionals: [command, ...paths] } = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      annotations: { type: 'string', short: 'a' }, out: { type: 'string', short: 'o' }, title: { type: 'string' }, format: { type: 'string' },
      redact: { type: 'string' }, 'max-text': { type: 'string' }, watch: { type: 'boolean', short: 'w' }, port: { type: 'string' },
      browser: { type: 'boolean', default: true }, session: { type: 'string' }, turn: { type: 'string' }, search: { type: 'string' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  });
  if (v.version) return console.log((JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version);
  if (v.help || !command || command === 'help') return console.log(HELP);
  const whole = (name: 'max-text' | 'port' | 'turn', least: number) => {
    if (v[name] === undefined) return undefined;
    const n = Number(v[name]);
    if (!Number.isInteger(n) || n < least) throw new TraceError([`--${name} needs a whole number of at least ${least}`]);
    return n;
  };
  const maxText = whole('max-text', 1), port = whole('port', 0), turn = whole('turn', 1);
  const options: LoadOptions = {
    ...(v.annotations && { annotations: v.annotations }), ...(v.title && { title: v.title }), ...(v.format && { format: v.format }),
    ...(v.redact && { redact: v.redact }), ...(maxText && { maxText }),
  };
  const visit = async (trace: SwarmTrace, live: boolean) => {
    const serving = await serve(trace, { ...(port !== undefined && { port }), live });
    console.log(`\nOpen ${serving.url} (Ctrl+C stops it)`);
    if (v.browser && process.stdout.isTTY) openBrowser(serving.url);
    return serving;
  };

  if (command === 'demo') return void (await visit(sampleTrace(), false));
  if (!['open', 'build', 'links', 'show', 'check', 'export'].includes(command)) throw new TraceError([`unknown command "${command}". Run: eosin --help`]);
  if (!paths.length) throw new TraceError([`eosin ${command} needs a file or folder`]);
  let before = stamp(paths, options);
  const loaded = await load(paths, options), { trace } = loaded;

  if (command === 'show') return console.log(v.json ? JSON.stringify(trace, null, 2) : show(trace, { ...(v.session && { session: v.session }), ...(turn && { turn }), ...(v.search && { search: v.search }) }));
  if (command === 'links') {
    if (!v.out) return console.log(listUnsettled(trace));
    // The file that is read may be the one that is written, so its decisions are kept.
    const notes = v.annotations ?? (existsSync(v.out) ? v.out : undefined);
    const written = draft(trace, notes ? (JSON.parse(readFileSync(notes, 'utf8')) as Annotations) : {});
    writeFileSync(v.out, JSON.stringify(written, null, 2) + '\n');
    return console.log(`Wrote ${v.out}, ${written.links!.filter(l => l.status === 'unsettled').length} links to look at`);
  }
  console.log(summary(loaded));
  if (command === 'check') return console.log('The trace is valid.');
  if (command === 'build' || command === 'export') {
    const out = v.out ?? (command === 'build' ? 'trace.swarm.json' : 'trace.html');
    writeFileSync(out, command === 'build' ? JSON.stringify(trace) + '\n' : exportPage(trace));
    console.log(`Wrote ${out}`);
    const notes = out.replace(/(\.swarm)?\.json$/, '') + '.annotations.json';
    if (command === 'build' && trace.unsettled?.length && !v.annotations && !existsSync(notes)) {
      writeFileSync(notes, JSON.stringify(draft(trace), null, 2) + '\n');
      console.log(`Wrote ${notes}, a draft with the open links. Set each to "confirmed" or "removed", then pass it with -a.`);
    }
    return;
  }
  const serving = await visit(trace, !!v.watch);
  if (!v.watch) return;
  console.log('Watching for new turns.');
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const now = stamp(paths, options);
      if (now === before) return;
      before = now;
      serving.update((await load(paths, options)).trace);
      serving.problem('');
    } catch (e) {
      serving.problem((e as Error).message);
    } finally {
      busy = false;
    }
  }, WATCH_MS);
}

// Reading SQLite is stable in practice but still prints a warning in Node 22.
process.removeAllListeners('warning');
process.on('warning', w => w.name !== 'ExperimentalWarning' && console.error(w.message));
// `eosin show … | head` closes the pipe early, which is fine.
process.stdout.on('error', (e: NodeJS.ErrnoException) => process.exit(e.code === 'EPIPE' ? 0 : 1));

main().catch((e: unknown) => {
  const known = e instanceof TraceError || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS') || (e as { syscall?: string }).syscall;
  console.error(known ? `eosin: ${(e as Error).message}` : e);
  process.exitCode = 1;
});
