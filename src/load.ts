import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Adapter, SourceFile } from './adapters/adapter.ts';
import { ADAPTERS } from './adapters/index.ts';
import { annotate, parseTrace, TraceError } from './check.ts';
import { assemble } from './recording.ts';
import type { AssembleOptions, RecordedSession } from './recording.ts';
import { FORMAT } from './trace.ts';
import type { SwarmTrace } from './trace.ts';

export interface LoadOptions extends AssembleOptions {
  /** The id of an adapter, when the format should not be guessed. */
  format?: string;
  annotations?: string;
  /** Words to blank out everywhere, one per line in the file. */
  redact?: string;
}

export interface Loaded {
  trace: SwarmTrace;
  /** How many sessions each adapter found. */
  found: Record<string, number>;
  /** Files that look like recordings but that no adapter knows. */
  unknown: string[];
  /** Every file the trace was made from. */
  files: string[];
}

const READABLE = /\.(jsonl|json|db)$/;

function walk(path: string): string[] {
  // Windows shells pass ~ on as it is.
  const full = resolve(path.replace(/^~(?=$|[\\/])/, homedir()));
  if (!existsSync(full)) throw new TraceError([`${path}: no such file or folder`]);
  if (!statSync(full).isDirectory()) return [full];
  return readdirSync(full, { withFileTypes: true })
    .filter(e => e.name !== 'node_modules' && e.name !== '.git')
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(e => (e.isDirectory() ? walk(join(full, e.name)) : e.isFile() && READABLE.test(e.name) ? [join(full, e.name)] : []));
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new TraceError([`${path}: ${e instanceof SyntaxError ? `not valid JSON (${e.message})` : (e as Error).message}`]);
  }
}

/** A JSONL file that is still being written may end in half a line, so broken lines are skipped. */
function readLines(text: string): unknown[] {
  return text.split('\n').flatMap(line => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });
}

async function readDatabase(path: string): Promise<unknown[]> {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = db.prepare("select name from sqlite_master where type = 'table'").all().map(t => t.name);
    if (!tables.includes('sessions') || !tables.includes('messages')) return [];
    const messages = db.prepare('select * from messages where session_id = ? order by id');
    return db.prepare('select * from sessions order by started_at').all().map(s => ({ ...s, messages: messages.all(s.id as string).map(m => ({ ...m })) }));
  } finally {
    db.close();
  }
}

async function open(path: string): Promise<SourceFile> {
  const records = path.endsWith('.db') ? await readDatabase(path) : path.endsWith('.jsonl') ? readLines(readFileSync(path, 'utf8')) : [readJson(path)];
  return {
    path,
    records,
    sibling(name) {
      const other = join(dirname(path), name);
      return other !== path && existsSync(other) ? readJson(other) : undefined;
    },
  };
}

const isTrace = (file: SourceFile) => file.records.length === 1 && (file.records[0] as { format?: unknown } | null)?.format === FORMAT;

function blank(trace: SwarmTrace, listPath: string): SwarmTrace {
  const words = readFileSync(listPath, 'utf8').split('\n').map(w => w.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!words.length) return trace;
  const pattern = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  const clean = (v: unknown): unknown =>
    typeof v === 'string' ? v.replace(pattern, '[redacted]') : Array.isArray(v) ? v.map(clean) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v;
  return { ...(clean(trace) as SwarmTrace), format: trace.format };
}

/** Changes whenever a file that `load` would read changes. */
export function stamp(paths: string[], options: LoadOptions = {}): string {
  return [...paths.flatMap(walk), ...[options.annotations, options.redact].flatMap(p => (p ? [resolve(p)] : []))]
    .map(f => {
      const { mtimeMs, size } = statSync(f);
      return `${f}:${mtimeMs}:${size}`;
    })
    .join('\n');
}

/** Reads session files, folders of them, or a finished swarm trace. */
export async function load(paths: string[], options: LoadOptions = {}): Promise<Loaded> {
  const chosen = options.format ? ADAPTERS.find(a => a.id === options.format) : undefined;
  if (options.format && !chosen) throw new TraceError([`unknown format "${options.format}" (known: ${ADAPTERS.map(a => a.id).join(', ')})`]);
  const files = [...new Set(paths.flatMap(walk))];
  const sessions = new Map<string, RecordedSession>();
  const found: Record<string, number> = {};
  const unknown: string[] = [], used: string[] = [];
  let trace: SwarmTrace | undefined;

  for (const path of files) {
    if (ADAPTERS.some(a => a.ignores?.test(path))) continue;
    const file = await open(path);
    if (isTrace(file)) {
      if (files.length > 1) throw new TraceError([`${path} is already a swarm trace. Open it on its own`]);
      trace = parseTrace(file.records[0]);
      used.push(path);
      continue;
    }
    const adapter: Adapter | undefined = chosen ?? ADAPTERS.find(a => a.detect(file));
    const read = adapter?.read(file).filter(s => s.turns.length) ?? [];
    if (!adapter) unknown.push(path);
    if (!read.length) continue;
    used.push(path);
    found[adapter!.id] = (found[adapter!.id] ?? 0) + read.length;
    for (const s of read) {
      const earlier = sessions.get(s.id);
      if (!earlier || earlier.turns.length < s.turns.length) sessions.set(s.id, s);
    }
  }
  if (!trace && !sessions.size) throw new TraceError([`found no agent sessions in ${paths.join(', ')}. Eosin reads:\n${ADAPTERS.map(a => `  ${a.id.padEnd(7)} ${a.reads}`).join('\n')}`]);
  trace ??= assemble([...sessions.values()], options);
  if (options.title) trace = { ...trace, title: options.title };
  if (options.annotations) {
    trace = annotate(trace, readJson(resolve(options.annotations)));
    used.push(resolve(options.annotations));
  }
  if (options.redact) trace = blank(trace, options.redact);
  return { trace, found, unknown, files: used };
}
