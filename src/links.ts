import type { RecordedSession, RecordedTurn } from './recording.ts';
import type { Message, SessionRef, TurnRef, UnsettledLink } from './trace.ts';

/**
 * Works out who started whom and who wrote to whom.
 *
 * A link counts as recorded in two cases only. Either both ends hold the same id, or the recording names the other
 * session and exactly one turn there holds the same words, compared from the first to the last. Everything else is
 * unsettled: it goes into the draft of the annotations with the likely match, and never onto the map.
 */
export function join(all: RecordedSession[]): { starts: Map<string, SessionRef>; messages: Message[]; unsettled: UnsettledLink[] } {
  const byId = new Map(all.map(s => [s.id, s]));
  const calls = new Ids(), arrivals = new Ids(), parents = new Map<string, { session: string; call?: string }>();
  for (const s of all) {
    s.turns.forEach((t, i) => {
      if (t.call !== undefined) calls.add(t.call, ref(s, i));
      if (t.arrived !== undefined) arrivals.add(t.arrived, ref(s, i));
    });
    for (const child of s.started ?? []) parents.set(child.session, { session: s.id, ...(child.call !== undefined && { call: child.call }) });
  }
  for (const s of all) {
    const noted = parents.get(s.id);
    // An agent deep in a tree may only know the one at the top. The one that started it noted the call.
    if (s.parent && (s.parent.call !== undefined || noted?.call === undefined || !byId.has(noted.session))) parents.set(s.id, { ...noted, ...s.parent });
  }
  const children = new Map<string, RecordedSession[]>();
  for (const s of all) {
    const up = parents.get(s.id)?.session;
    if (up !== undefined && up !== s.id) children.set(up, [...(children.get(up) ?? []), s]);
  }

  const messages: Message[] = [], unsettled: UnsettledLink[] = [];
  const seen = new Set<string>();
  const settle = (from: TurnRef, to: TurnRef) => {
    const key = JSON.stringify([from, to]);
    if (!seen.has(key)) messages.push({ from, to });
    seen.add(key);
  };
  /** Calls that a report names as the start of the agent that wrote it. */
  const proven = new Map<string, TurnRef>();

  for (const s of all)
    s.turns.forEach((t, i) => {
      const here = ref(s, i);
      t.reports?.forEach((report, k) => {
        const asker = report.answers === undefined ? undefined : arrivals.get(report.answers);
        const writers = asker ? [byId.get(asker.session)!].filter(w => w !== s) : report.session === undefined ? children.get(s.id) ?? [] : [byId.get(report.session)].filter(w => w !== undefined && w !== s) as RecordedSession[];
        if (!writers.length) return;
        if (report.text === undefined) return writers.length === 1 && writers[0]!.turns.at(-1)!.kind === 'note' ? settle(ref(writers[0]!, writers[0]!.turns.length - 1), here) : undefined;
        const same = writers.flatMap(w => matches(w, report.text!, 'note'));
        // Without a name, the same words could also come from an agent whose recording is missing.
        const missing = !asker && report.session === undefined && writers.length < s.turns.reduce((n, q) => n + (q.tasks?.length ?? 0), 0);
        if (same.length === 1 && !missing) {
          settle(same[0]!, here);
          const started = report.call === undefined ? undefined : calls.get(report.call, s.id);
          if (started) proven.set(same[0]!.session, started);
          return;
        }
        const asked = !asker && report.session === undefined ? writers.filter(w => words(w.turns[0]!) === plain(report.task)) : writers;
        if (!same.length && !asked.length) return;
        const likely = nearest(same.length ? same : asked.map(w => ref(w, w.turns.length - 1)), r => at(byId, r).time, t.time, 'before');
        const who = !asker && report.session === undefined ? 'The recording does not name the agent' : 'The recording names the agent but not the turn';
        unsettled.push({ id: `report:${s.id}:${i + 1}:${k + 1}`, kind: 'message', from: likely, to: here, why: `${who}, and ${missing ? 'some agents it started are not in this trace' : `${holding(same.length)} exactly these words`}.` });
      });

      if (t.failed) return;
      t.sent?.forEach((sent, k) => {
        const arrived = sent.id === undefined ? undefined : arrivals.get(sent.id, sent.session);
        if (arrived) return arrived.session === s.id ? undefined : settle(here, arrived);
        const reader = sent.session === undefined ? undefined : byId.get(sent.session);
        if (!reader || reader === s) return;
        const same = sent.text === undefined ? [] : matches(reader, sent.text, 'received');
        if (same.length === 1) return settle(here, same[0]!);
        const after = reader.turns.flatMap((q, j) => (j > 0 && q.kind === 'received' && (q.time ?? Infinity) >= (t.time ?? 0) - 1000 ? [ref(reader, j)] : []));
        if (!same.length && !after.length) return;
        const likely = nearest(same.length ? same : after, r => at(byId, r).time, t.time, 'after');
        unsettled.push({ id: `sent:${s.id}:${i + 1}:${k + 1}`, kind: 'message', from: here, to: likely, why: `The recording names the agent this went to but not the turn that read it, and ${holding(same.length)} exactly these words.` });
      });
    });

  const starts = new Map<string, SessionRef>();
  for (const s of all) {
    const parent = parents.get(s.id), up = byId.get(parent?.session ?? '');
    const exact = (parent?.call === undefined ? undefined : calls.get(parent.call, parent.session)) ?? proven.get(s.id);
    if (exact && exact.session !== s.id) {
      starts.set(s.id, exact);
      // The call that started it also returned its last words: that is its report.
      const last = s.turns.at(-1)!, returned = at(byId, exact);
      if (last.kind === 'note' && words(last) && plain(returned.output) === words(last)) settle(ref(s, s.turns.length - 1), exact);
      continue;
    }
    if (!up || up === s) continue;
    const task = words(s.turns[0]!);
    const gave = up.turns.flatMap((t, i) => (t.tasks?.some(x => plain(x) === task) ? [ref(up, i)] : []));
    if (gave.length === 1) {
      starts.set(s.id, gave[0]!);
      continue;
    }
    starts.set(s.id, { session: up.id });
    const open = gave.length ? gave : up.turns.flatMap((t, i) => (t.kind === 'subagent' ? [ref(up, i)] : []));
    if (open.length) unsettled.push({ id: `start:${s.id}`, kind: 'start', from: nearest(open, r => at(byId, r).time, s.turns[0]!.time, 'before'), to: { session: s.id }, why: `The recording names the agent that started this one but not the turn, and ${gave.length ? `${gave.length} turns gave` : 'no turn gave'} exactly this task.` });
  }
  return { starts, messages, unsettled };
}

/** Turns by an id in the recording. Some models number their calls, so the same id can stand in several sessions. */
class Ids {
  private readonly found = new Map<string, TurnRef[]>();

  add(id: string, turn: TurnRef) {
    this.found.set(id, [...(this.found.get(id) ?? []), turn]);
  }

  /** The one turn with this id, first in the session that is named and then in all. */
  get(id: string, session?: string): TurnRef | undefined {
    const all = this.found.get(id) ?? [], near = all.filter(r => r.session === session), one = near.length ? near : all;
    return one.length === 1 ? one[0] : undefined;
  }
}

const ref = (s: RecordedSession, i: number): TurnRef => ({ session: s.id, turn: i + 1 });
const at = (byId: Map<string, RecordedSession>, r: TurnRef) => byId.get(r.session)!.turns[r.turn - 1]!;
const holding = (n: number) => (n ? `${n} turns hold` : 'no turn holds');
const plain = (text: string | undefined) => text?.replace(/\s+/g, ' ').trim() ?? '';
const words = (t: RecordedTurn) => plain(t.message ?? t.input);

/** The turns of a session that hold exactly this text. */
function matches(s: RecordedSession, text: string, kind: RecordedTurn['kind']): TurnRef[] {
  const wanted = plain(text);
  return wanted ? s.turns.flatMap((t, i) => (t.kind === kind && words(t) === wanted ? [ref(s, i)] : [])) : [];
}

/** The last one before a time, or the first one after it. Only ever used for the likely match in a draft. */
function nearest(refs: TurnRef[], timeOf: (r: TurnRef) => number | undefined, time: number | undefined, side: 'before' | 'after'): TurnRef {
  const sorted = [...refs].sort((a, b) => (timeOf(a) ?? 0) - (timeOf(b) ?? 0));
  if (time === undefined) return sorted.at(side === 'before' ? -1 : 0)!;
  return side === 'before' ? sorted.findLast(r => (timeOf(r) ?? 0) <= time + 1000) ?? sorted[0]! : sorted.find(r => (timeOf(r) ?? Infinity) >= time - 1000) ?? sorted.at(-1)!;
}
