import { TraceError } from './check.ts';
import { turnRef } from './trace.ts';
import type { Session, SwarmTrace, Turn } from './trace.ts';

export interface ShowOptions {
  session?: string;
  turn?: number;
  search?: string;
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`;
const flat = (s: string, most: number) => {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length > most ? line.slice(0, most - 1) + '…' : line;
};
const seconds = (t: Turn) => (t.durationMs === undefined ? '' : `${(t.durationMs / 1000).toFixed(t.durationMs < 10_000 ? 1 : 0)} s`);
const turnLine = (t: Turn, i: number) => [String(i + 1).padStart(5), t.kind.padEnd(8), flat(t.title, 110), t.tool && `(${t.tool})`, t.failed && '[failed]', seconds(t)].filter(Boolean).join('  ');

function find(trace: SwarmTrace, name: string): Session {
  const exact = trace.sessions.filter(s => s.id === name || s.name === name);
  const hits = exact.length ? exact : trace.sessions.filter(s => s.id.startsWith(name));
  if (hits.length === 1) return hits[0]!;
  throw new TraceError([hits.length ? `${hits.length} sessions match "${name}". Use one of their ids: ${hits.map(s => s.id).join(', ')}` : `no session is called "${name}"`]);
}

/** The trace as plain text, with the same turn numbers as the viewer, so an agent can read it and mark violations. */
export function show(trace: SwarmTrace, { session, turn, search }: ShowOptions): string {
  const sessions = session ? [find(trace, session)] : trace.sessions;
  if (turn !== undefined) {
    if (!session) throw new TraceError(['--turn needs --session']);
    const t = sessions[0]!.turns[turn - 1];
    if (!t) throw new TraceError([`${session} has turns 1 to ${sessions[0]!.turns.length}`]);
    return [`${sessions[0]!.name}, turn ${turn} of ${sessions[0]!.turns.length}`, turnLine(t, turn - 1).trim(), t.at ?? '', ...(['thinking', 'input', 'output'] as const).flatMap(k => (t[k] ? [`\n--- ${k}`, t[k]] : []))].filter(Boolean).join('\n');
  }
  if (search) {
    const needle = search.toLowerCase(), lines: string[] = [];
    for (const s of sessions)
      s.turns.forEach((t, i) => {
        for (const k of ['title', 'thinking', 'input', 'output'] as const) {
          const at = t[k]?.toLowerCase().indexOf(needle) ?? -1;
          if (at < 0) continue;
          lines.push(`${s.id}  turn ${i + 1}  ${k}: …${flat(t[k]!.slice(Math.max(0, at - 60), at + needle.length + 90), 200)}…`);
          break;
        }
      });
    return lines.join('\n') || `nothing contains "${search}"`;
  }
  if (session) {
    const s = sessions[0]!;
    return [`${s.name} (${s.id})`, ...s.turns.map(turnLine)].join('\n');
  }
  const head = `${trace.title}: ${[count(trace.sessions.length, 'session'), count(trace.sessions.reduce((n, s) => n + s.turns.length, 0), 'turn'), count(trace.messages.length, 'message'), count(trace.violations.length, 'violation')].join(', ')}`;
  return [head, '', ...trace.sessions.map(s => {
    const from = s.startedBy ?? s.continues, failed = s.turns.filter(t => t.failed).length;
    return [s.id, s.name !== s.id && s.name, count(s.turns.length, 'turn'), failed && `${failed} failed`, s.group, s.model, from && `${s.startedBy ? 'started by' : 'went on from'} ${turnRef(from)}`].filter(Boolean).join('  ');
  })].join('\n');
}
