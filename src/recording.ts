import type { Session, SwarmTrace, Turn, TurnKind, TurnRef } from './trace.ts';
import { FORMAT, VERSION } from './trace.ts';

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
  /** Ids of sessions this turn sent a message to. */
  sentTo?: string[];
  /** Id of the session whose last turn is read here. */
  resultOf?: string[];
}

export interface RecordedSession {
  id: string;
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

const sameTurn = (a: RecordedTurn | undefined, b: RecordedTurn | undefined) => !!a && !!b && a.kind === b.kind && a.input === b.input && a.time === b.time;

/** Drops the turns a forked session copied, and finds the turn it left from. */
function unfork(all: RecordedSession[]) {
  const byId = new Map(all.map(s => [s.id, s]));
  const left = new Map<string, TurnRef>();
  const sessions = all.map(s => {
    const original = s.fork && byId.get(s.fork.session);
    if (!original || original === s) return s;
    let copied = 0;
    if (s.fork!.after === undefined) while (sameTurn(s.turns[copied], original.turns[copied])) copied++;
    const after = s.fork!.after ?? (copied || original.turns.length);
    if (after > 0) left.set(s.id, { session: original.id, turn: Math.min(after, original.turns.length) });
    return copied ? { ...s, turns: s.turns.slice(copied) } : s;
  });
  return { sessions, left };
}

/** Joins sessions from any mix of tools into one swarm trace and works out who started whom and who wrote to whom. */
export function assemble(recorded: RecordedSession[], options: AssembleOptions = {}): SwarmTrace {
  const cut = cutter(options.maxText ?? 4000);
  const { sessions: whole, left } = unfork(recorded.filter(s => s.turns.length));
  const all = whole.filter(s => s.turns.length);
  const byId = new Map(all.map(s => [s.id, s]));
  const startOf = (s: RecordedSession) => s.turns.find(t => t.time !== undefined)?.time ?? Infinity;
  all.sort((a, b) => startOf(a) - startOf(b) || 0);

  const calls = new Map<string, TurnRef>();
  const starters = new Map<string, { session: string; call?: string; name?: string; role?: string }>();
  for (const s of all) {
    s.turns.forEach((t, i) => t.call !== undefined && calls.set(t.call, { session: s.id, turn: i + 1 }));
    for (const child of s.started ?? []) starters.set(child.session, { ...child, session: s.id });
  }
  const startedBy = (s: RecordedSession): TurnRef | undefined => {
    const noted = starters.get(s.id);
    const call = s.parent?.call ?? noted?.call;
    const exact = call === undefined ? undefined : calls.get(call);
    if (exact && exact.session !== s.id) return exact;
    const up = byId.get(s.parent?.session ?? noted?.session ?? '');
    if (!up || up === s) return undefined;
    const task = s.turns[0]?.input?.trim().slice(0, 200);
    const byTask = task ? up.turns.findIndex(t => t.kind === 'subagent' && t.input?.includes(task)) : -1;
    if (byTask >= 0) return { session: up.id, turn: byTask + 1 };
    const began = startOf(s) + 1000;
    const before = (kind?: TurnKind) => up.turns.findLastIndex(t => (t.time ?? -Infinity) <= began && (!kind || t.kind === kind));
    const near = before('subagent');
    return { session: up.id, turn: Math.max(0, near >= 0 ? near : before()) + 1 };
  };

  const used = new Map<string, number>();
  const nameOf = (s: RecordedSession) => {
    const base = s.name?.trim() || starters.get(s.id)?.name?.trim() || firstLine(s.turns.find(t => t.input)?.input ?? '', 40) || s.id;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return n > 1 ? `${base} (${n})` : base;
  };

  const sessions = all.map((s): Session => {
    const when = timings(s.turns);
    const parent = startedBy(s);
    const role = s.role ?? starters.get(s.id)?.role;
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
          title: t.title || firstLine(t.input || t.output || t.thinking || '') || t.tool || 'Empty message',
          ...(t.tool && { tool: t.tool }),
          ...(thinking && { thinking }),
          ...(input && { input }),
          ...(output && { output }),
          ...(t.failed && { failed: true }),
        };
      }),
    };
  });

  const messages: SwarmTrace['messages'] = [];
  const started = new Map(sessions.map(s => [s.id, s.startedBy]));
  const reported = new Set(all.flatMap(s => s.turns.flatMap(t => t.resultOf ?? [])));
  const bare = (text: string | undefined) => text?.replace(/\s+/g, ' ').trim() ?? '';
  for (const s of all) {
    // Most formats do not say that a result is a subagent's last message, but the words give it away.
    const up = reported.has(s.id) ? undefined : started.get(s.id), words = bare(s.turns.at(-1)!.input).slice(0, 80);
    if (up && words && bare(byId.get(up.session)!.turns[up.turn - 1]!.output).includes(words)) messages.push({ from: { session: s.id, turn: s.turns.length }, to: up });
    s.turns.forEach((t, i) => {
      const here = { session: s.id, turn: i + 1 };
      for (const id of t.resultOf ?? []) {
        const from = byId.get(id);
        if (from && from !== s) messages.push({ from: { session: id, turn: from.turns.length }, to: here });
      }
      for (const id of t.sentTo ?? []) {
        const to = byId.get(id);
        const read = to?.turns.findIndex(q => q.kind === 'received' && (q.time ?? Infinity) >= (t.time ?? 0) - 1000) ?? -1;
        if (to && to !== s && read >= 0) messages.push({ from: here, to: { session: id, turn: read + 1 } });
      }
    });
  }
  return { format: FORMAT, version: VERSION, title: options.title ?? 'Swarm trace', sessions, messages, violations: [] };
}
