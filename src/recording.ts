import type { Session, SessionRef, SwarmTrace, Turn, TurnKind } from './trace.ts';
import { FORMAT, VERSION } from './trace.ts';
import { join } from './links.ts';

/** What an adapter gets from one turn of a recording. Times are epoch milliseconds. */
export interface RecordedTurn {
  kind: TurnKind;
  title?: string;
  tool?: string;
  thinking?: string;
  input?: string;
  output?: string;
  failed?: boolean;
  /** When the message arrived or the tool was called. */
  time?: number;
  /** When the tool's result was back. */
  end?: number;
  /** The id of the tool call, so that other sessions can refer to this turn. */
  call?: string;
  /** The message itself, when `input` or `output` wraps it in other words. */
  message?: string;
  /** Tasks this turn gave to agents it started, word for word. */
  tasks?: string[];
  /** Messages this turn sent. */
  sent?: Sent[];
  /** The id the recording gives to the message that arrives in this turn. */
  arrived?: string;
  /** What other agents reported back and this turn is the first to read. */
  reports?: Report[];
}

/** One message as its sender recorded it. An `id` that also arrives somewhere settles both ends. */
export interface Sent {
  id?: string;
  /** The session it went to. */
  session?: string;
  text?: string;
}

/** A report as its reader recorded it. */
export interface Report {
  /** The session that wrote it. Left out when the recording does not say, then it is one of the agents this session started. */
  session?: string;
  /** Its words. Left out when the whole session ran for this one report. */
  text?: string;
  /** What the agent was asked to do, when the report repeats it. */
  task?: string;
  /** The tool call that started the agent, when the report names it. */
  call?: string;
  /** The id of the message this answers. Whoever read that message wrote this. */
  answers?: string;
}

export interface RecordedSession {
  id: string;
  /** Another id that other sessions use for this one. */
  alias?: string;
  name?: string;
  role?: string;
  model?: string;
  harness: string;
  /** The session that started this one, and the tool call that did it if this recording says so. */
  parent?: { session: string; call?: string };
  /** Sessions that this one started, for tools that note it on the parent's side. */
  started?: { session: string; call?: string; name?: string; role?: string }[];
  /** This session began as a copy of another one. Turns both have are kept in the other one only, unless `after` gives the turn it left from. */
  fork?: { session: string; after?: number };
  turns: RecordedTurn[];
}

const TITLE = 90;
const RESUMED_AFTER = 15 * 60_000;

export function firstLine(text: string, max = TITLE): string {
  const line = text.split('\n').map(l => l.replace(/^[\s#>*`-]+/, '').replace(/[*`]/g, '').trim()).find(Boolean) ?? '';
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)) + '…';
}

function cutter(max: number) {
  return (text: string | undefined) => {
    const t = text?.trim();
    if (!t) return undefined;
    return t.length <= max ? t : `${t.slice(0, max)}\n[${(t.length - max).toLocaleString('en')} more characters]`;
  };
}

/** A turn lasts from the event before it, when the model starts to think, until its result is back. */
function timings(turns: RecordedTurn[]) {
  const ends: number[] = [];
  let latest = -Infinity;
  return turns.map(t => {
    if (t.time === undefined) return {};
    const called = Math.max(t.time, t.end ?? t.time);
    let began = t.time;
    if (t.kind !== 'prompt' && t.kind !== 'received') {
      const before = ends.filter(e => e <= t.time!).reduce((a, b) => Math.max(a, b), -Infinity);
      if (t.time - before < RESUMED_AFTER) began = before;
    }
    ends.push(called);
    if (ends.length > 64) ends.shift();
    began = Math.max(began, Math.min(latest, t.time));
    latest = Math.max(latest, began);
    return { at: new Date(began).toISOString(), ...(called > began && { durationMs: Math.round(called - began) }) };
  });
}

export interface AssembleOptions {
  title?: string;
  /** Longer texts are cut to this many characters. */
  maxText?: number;
}

/** Puts the id of a session wherever another session uses its alias. An alias that two sessions share names nobody. */
function unalias(all: RecordedSession[]): RecordedSession[] {
  const shared = new Map<string, string | undefined>();
  for (const s of all) if (s.alias !== undefined) shared.set(s.alias, shared.has(s.alias) ? undefined : s.id);
  if (!shared.size) return all;
  const ids = new Set(all.map(s => s.id));
  const named = <T extends { session?: string }>(x: T): T => {
    const id = x.session === undefined || ids.has(x.session) ? undefined : shared.get(x.session);
    return id === undefined ? x : { ...x, session: id };
  };
  return all.map(s => ({
    ...s,
    ...(s.parent && { parent: named(s.parent) }),
    ...(s.fork && { fork: named(s.fork) }),
    ...(s.started && { started: s.started.map(named) }),
    turns: s.turns.map(t => (t.sent || t.reports ? { ...t, ...(t.sent && { sent: t.sent.map(named) }), ...(t.reports && { reports: t.reports.map(named) }) } : t)),
  }));
}

const sameTurn = (a: RecordedTurn | undefined, b: RecordedTurn | undefined) => !!a && !!b && a.kind === b.kind && a.input === b.input && a.time === b.time;

/** Drops the turns a forked session copied, and finds the turn it left from. */
function unfork(all: RecordedSession[]) {
  const byId = new Map(all.map(s => [s.id, s]));
  const left = new Map<string, SessionRef>();
  const sessions = all.map(s => {
    const original = s.fork && byId.get(s.fork.session);
    if (!original || original === s) return s;
    let copied = 0;
    if (s.fork!.after === undefined) while (sameTurn(s.turns[copied], original.turns[copied])) copied++;
    // An agent can start with a copy of its parent's turns or without one.
    if (!copied && s.parent?.session === original.id) return s;
    const after = s.fork!.after ?? copied;
    left.set(s.id, { session: original.id, ...(after > 0 && { turn: Math.min(after, original.turns.length) }) });
    return copied ? { ...s, turns: s.turns.slice(copied) } : s;
  });
  return { sessions, left };
}

/** Joins sessions from any mix of tools into one swarm trace. */
export function assemble(recorded: RecordedSession[], options: AssembleOptions = {}): SwarmTrace {
  const cut = cutter(options.maxText ?? 4000);
  const { sessions: whole, left } = unfork(unalias(recorded.filter(s => s.turns.length)));
  const all = whole.filter(s => s.turns.length);
  const startOf = (s: RecordedSession) => s.turns.find(t => t.time !== undefined)?.time ?? Infinity;
  all.sort((a, b) => startOf(a) - startOf(b) || 0);

  const named = new Map(all.flatMap(s => (s.started ?? []).map(child => [child.session, child] as const)));
  const { starts, messages, unsettled } = join(all);

  const used = new Map<string, number>();
  const nameOf = (s: RecordedSession) => {
    const base = s.name?.trim() || named.get(s.id)?.name?.trim() || firstLine(s.turns.find(t => t.input)?.input ?? '', 40) || s.id;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return n > 1 ? `${base} (${n})` : base;
  };

  const sessions = all.map((s): Session => {
    const when = timings(s.turns);
    const parent = starts.get(s.id);
    const role = s.role ?? named.get(s.id)?.role;
    const origin = left.get(s.id);
    return {
      id: s.id,
      name: nameOf(s),
      ...(role && { role }),
      ...(s.model && { model: s.model }),
      harness: s.harness,
      ...(parent && { startedBy: parent }),
      ...(origin && { continues: origin }),
      turns: s.turns.map((t, i): Turn => {
        const thinking = cut(t.thinking), input = cut(t.input), output = cut(t.output);
        return {
          kind: t.kind,
          ...when[i],
          title: t.title || firstLine((t.kind === 'received' && t.message) || t.input || t.output || t.thinking || '') || t.tool || 'Empty message',
          ...(t.tool && { tool: t.tool }),
          ...(thinking && { thinking }),
          ...(input && { input }),
          ...(output && { output }),
          ...(t.failed && { failed: true }),
        };
      }),
    };
  });

  return { format: FORMAT, version: VERSION, title: options.title ?? 'Swarm trace', sessions, messages, violations: [], ...(unsettled.length && { unsettled }) };
}
