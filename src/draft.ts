import { turnRef } from './trace.ts';
import type { Annotations, LinkNote, SessionRef, SwarmTrace } from './trace.ts';

const SCHEMA = 'https://raw.githubusercontent.com/jasonwcfan/eosin/main/schema/annotations.schema.json';

/** Annotations with every open link added as `unsettled`. What they already say stays as it is, so this can run again after a new build. */
export function draft(trace: SwarmTrace, annotations: Annotations = {}): Annotations {
  const known = new Set(annotations.links?.map(l => l.id));
  const added = (trace.unsettled ?? []).filter(l => !known.has(l.id)).map(({ id, kind, from, to, why }): LinkNote => ({ id, kind, status: 'unsettled', from, to, why }));
  return { $schema: SCHEMA, ...annotations, links: [...(annotations.links ?? []), ...added] };
}

/** The open links as text, with the turns they may join. */
export function listUnsettled(trace: SwarmTrace): string {
  const open = trace.unsettled ?? [];
  if (!open.length) return 'Every link in this trace is recorded or confirmed.';
  const byId = new Map(trace.sessions.map(s => [s.id, s]));
  const end = (r: SessionRef) => {
    const s = byId.get(r.session)!;
    return `${s.name} (${turnRef(r)})${r.turn === undefined ? '' : `: ${s.turns[r.turn - 1]!.title}`}`;
  };
  return open.map(l => `${l.id}\n  likely  ${end(l.from)}\n  ${l.kind === 'start' ? 'started' : 'read by'} ${end(l.to)}\n  why     ${l.why}`).join('\n\n');
}
