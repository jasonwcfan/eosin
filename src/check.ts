import { FORMAT, TURN_KINDS, VERSION } from './trace.ts';
import type { Annotations, LinkNote, Session, SessionRef, SwarmTrace, TurnRef, Violation } from './trace.ts';

/** Lists everything wrong with a file at once, so it can be fixed in one pass. */
export class TraceError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join('\n'));
    this.name = 'TraceError';
    this.problems = problems;
  }
}

type Fields = Record<string, unknown>;
type Shape = Record<string, 'string' | 'number' | 'boolean' | 'object' | 'array'>;
const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const typeName = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);

const TURN: Shape = { kind: 'string', at: 'string', durationMs: 'number', title: 'string', tool: 'string', thinking: 'string', input: 'string', output: 'string', failed: 'boolean' };
const SESSION: Shape = { id: 'string', name: 'string', role: 'string', group: 'string', model: 'string', harness: 'string', startedBy: 'object', continues: 'object', turns: 'array' };
const REF: Shape = { session: 'string', turn: 'number' };
const SETTLED: Shape = { id: 'string', kind: 'string', status: 'string', from: 'object', to: 'object', why: 'string' };
const UNSETTLED: Shape = { id: 'string', kind: 'string', from: 'object', to: 'object', why: 'string' };
const STATUSES: readonly unknown[] = ['unsettled', 'confirmed', 'removed'];
const MESSAGE: Shape = { from: 'object', to: 'object' };
const STEP: Shape = { ...REF, id: 'string', title: 'string', note: 'string', quote: 'string' };
const LINK: Shape = { from: 'string', to: 'string', how: 'string' };
const VIOLATION: Shape = { id: 'string', title: 'string', description: 'string', severity: 'string', markedBy: 'string', steps: 'array', links: 'array' };
const ANNOTATIONS: Shape = { $schema: 'string', title: 'string', description: 'string', sessions: 'object', messages: 'array', links: 'array', violations: 'array' };
const TRACE: Shape = { $schema: 'string', format: 'string', version: 'number', title: 'string', description: 'string', sessions: 'array', messages: 'array', violations: 'array', unsettled: 'array' };
const RENAME: Shape = { name: 'string', role: 'string', group: 'string', model: 'string', startedBy: 'object' };

class Checker {
  problems: string[] = [];
  say(where: string, what: string) {
    this.problems.push(`${where}: ${what}`);
  }

  fields(v: unknown, where: string, shape: Shape, required: string[]): v is Fields {
    if (!isObject(v)) {
      this.say(where, `expected an object, got ${typeName(v)}`);
      return false;
    }
    for (const key of required) if (v[key] === undefined) this.say(where, `"${key}" is missing`);
    for (const [key, value] of Object.entries(v)) {
      const want = shape[key];
      if (!want) this.say(where, `unknown field "${key}" (known: ${Object.keys(shape).join(', ')})`);
      else if (value !== undefined && typeName(value) !== want) this.say(where, `"${key}" must be a ${want}, got ${typeName(value)}`);
    }
    return true;
  }

  list(v: unknown): unknown[] {
    return Array.isArray(v) ? v : [];
  }

  ref(v: unknown, where: string, needsTurn = true) {
    this.fields(v, where, REF, needsTurn ? ['session', 'turn'] : ['session']);
  }

  links(v: unknown, where: string, shape: Shape, required: string[]) {
    this.list(v).forEach((l, i) => {
      const at = `${where}[${i}]`;
      if (!this.fields(l, at, shape, required)) return;
      if (l.kind !== 'start' && l.kind !== 'message') this.say(at, '"kind" must be start or message');
      if (shape.status && !STATUSES.includes(l.status)) this.say(at, `"status" must be one of ${STATUSES.join(', ')}`);
      this.ref(l.from, `${at}.from`);
      this.ref(l.to, `${at}.to`, l.kind !== 'start');
    });
  }

  messages(v: unknown, where: string) {
    this.list(v).forEach((m, i) => {
      const at = `${where}[${i}]`;
      if (!this.fields(m, at, MESSAGE, ['from', 'to'])) return;
      this.ref(m.from, `${at}.from`);
      this.ref(m.to, `${at}.to`);
    });
  }

  violations(v: unknown, where: string) {
    const ids = new Set<unknown>();
    this.list(v).forEach((item, i) => {
      const at = `${where}[${i}]`;
      if (!this.fields(item, at, VIOLATION, ['id', 'title', 'steps'])) return;
      if (ids.has(item.id)) this.say(at, `another violation already has the id "${item.id}"`);
      ids.add(item.id);
      if (item.severity !== undefined && !['low', 'medium', 'high'].includes(String(item.severity))) this.say(at, '"severity" must be low, medium or high');
      if (Array.isArray(item.steps) && !item.steps.length) this.say(at, '"steps" needs at least one turn');
      const steps = new Set<unknown>();
      this.list(item.steps).forEach((step, k) => {
        const here = `${at}.steps[${k}]`;
        if (!this.fields(step, here, STEP, ['id', 'session', 'turn', 'title'])) return;
        if (steps.has(step.id)) this.say(here, `another step already has the id "${step.id}"`);
        steps.add(step.id);
      });
      this.list(item.links).forEach((link, k) => {
        const here = `${at}.links[${k}]`;
        if (!this.fields(link, here, LINK, ['from', 'to'])) return;
        for (const end of ['from', 'to'] as const) if (!steps.has(link[end])) this.say(here, `"${end}" is "${link[end]}", which is not the id of a step in this violation`);
        if (link.from === link.to) this.say(here, 'a link must join two different steps');
      });
    });
  }

  session(v: unknown, where: string) {
    if (!this.fields(v, where, SESSION, ['id', 'name', 'turns'])) return;
    if (v.startedBy !== undefined) this.ref(v.startedBy, `${where}.startedBy`, false);
    if (v.continues !== undefined) this.ref(v.continues, `${where}.continues`, false);
    if (Array.isArray(v.turns) && !v.turns.length) this.say(where, '"turns" is empty');
    this.list(v.turns).forEach((t, i) => {
      const at = `${where}.turns[${i}]`;
      if (!this.fields(t, at, TURN, ['kind', 'title'])) return;
      if (!(TURN_KINDS as readonly unknown[]).includes(t.kind)) this.say(at, `"kind" must be one of ${TURN_KINDS.join(', ')}`);
      if (typeof t.at === 'string' && Number.isNaN(Date.parse(t.at))) this.say(at, `"at" is not an ISO 8601 time: ${t.at}`);
      if (typeof t.durationMs === 'number' && !(t.durationMs >= 0)) this.say(at, '"durationMs" must not be negative');
    });
  }

  done() {
    if (this.problems.length) throw new TraceError(this.problems);
  }
}

/** Turns a reference written by hand into one that uses a session's id. Names work when only one session has them. */
function resolver(sessions: Session[], c: Checker, earlierNames: Session[] = []) {
  const byId = new Map(sessions.map(s => [s.id, s]));
  const byName = new Map<string, Set<string>>();
  for (const s of [...sessions, ...earlierNames]) byName.set(s.name, (byName.get(s.name) ?? new Set()).add(s.id));
  return <T extends SessionRef>(ref: T, where: string): T => {
    const named = [...(byName.get(ref.session) ?? [])];
    const session = byId.get(named.length === 1 && !byId.has(ref.session) ? named[0]! : ref.session);
    if (!session) c.say(where, named.length ? `${named.length} sessions are named "${ref.session}", use the id` : `there is no session "${ref.session}"`);
    else if (ref.turn !== undefined && (!Number.isInteger(ref.turn) || ref.turn < 1 || ref.turn > session.turns.length)) c.say(where, `${session.name} has turns 1 to ${session.turns.length}, not ${ref.turn}`);
    return session ? { ...ref, session: session.id } : ref;
  };
}

const at = (sessions: Session[], ref: TurnRef) => sessions.find(s => s.id === ref.session)?.turns[ref.turn - 1];

function resolveViolations(violations: Violation[], sessions: Session[], c: Checker, resolve = resolver(sessions, c)): Violation[] {
  return violations.map((v, i) => ({
    ...v,
    steps: v.steps.map((step, k) => {
      const where = `violations[${i}].steps[${k}]`;
      const found = resolve(step, where);
      const turn = at(sessions, found);
      if (turn && step.quote && ![turn.thinking, turn.input, turn.output, turn.title].some(text => text?.includes(step.quote!))) c.say(where, 'the quote does not appear in that turn. Copy it exactly');
      return found;
    }),
  }));
}

export function parseTrace(data: unknown): SwarmTrace {
  const c = new Checker();
  if (!isObject(data) || data.format !== FORMAT) throw new TraceError([`not a swarm trace: "format" must be "${FORMAT}"`]);
  if (data.version !== VERSION) throw new TraceError([`this version of Eosin reads swarm traces of version ${VERSION}, not ${String(data.version)}`]);
  c.fields(data, 'trace', TRACE, ['title', 'sessions']);
  c.list(data.sessions).forEach((s, i) => c.session(s, `sessions[${i}]`));
  if (Array.isArray(data.sessions) && !data.sessions.length) c.say('trace', '"sessions" is empty');
  c.messages(data.messages, 'messages');
  c.violations(data.violations, 'violations');
  c.links(data.unsettled, 'unsettled', UNSETTLED, ['id', 'kind', 'from', 'to', 'why']);
  c.done();
  const trace = { ...data, messages: data.messages ?? [], violations: data.violations ?? [] } as unknown as SwarmTrace;
  return resolveTrace(trace, c);
}

function resolveTrace(trace: SwarmTrace, c: Checker): SwarmTrace {
  const seen = new Set<string>();
  for (const s of trace.sessions) {
    if (seen.has(s.id)) c.say('sessions', `two sessions have the id "${s.id}"`);
    seen.add(s.id);
  }
  const resolve = resolver(trace.sessions, c);
  const sessions = trace.sessions.map(s => ({
    ...s,
    ...(s.startedBy && { startedBy: resolve(s.startedBy, `${s.name}.startedBy`) }),
    ...(s.continues && { continues: resolve(s.continues, `${s.name}.continues`) }),
  }));
  const parents = new Map(sessions.map(s => [s.id, s.startedBy?.session]));
  for (const s of sessions) {
    const path = new Set<string>();
    for (let id: string | undefined = s.id; id; id = parents.get(id)) {
      if (path.has(id)) {
        c.say(s.name, 'started itself, directly or through other sessions');
        break;
      }
      path.add(id);
    }
  }
  const messages = trace.messages.map((m, i) => ({ from: resolve(m.from, `messages[${i}].from`), to: resolve(m.to, `messages[${i}].to`) }));
  const violations = resolveViolations(trace.violations, sessions, c);
  const unsettled = trace.unsettled?.map((l, i) => ({ ...l, from: resolve(l.from, `unsettled[${i}].from`), to: resolve(l.to, `unsettled[${i}].to`) }));
  c.done();
  return { ...trace, sessions, messages, violations, ...(unsettled && { unsettled }) };
}

/** Adds names, groups, messages, links and violations to a trace. What the annotations say wins; their violations replace earlier ones with the same id. */
export function annotate(trace: SwarmTrace, data: unknown): SwarmTrace {
  const c = new Checker();
  if (!c.fields(data, 'annotations', ANNOTATIONS, [])) throw new TraceError(c.problems);
  if (isObject(data.sessions)) for (const [id, v] of Object.entries(data.sessions)) if (c.fields(v, `sessions["${id}"]`, RENAME, []) && v.startedBy !== undefined) c.ref(v.startedBy, `sessions["${id}"].startedBy`, false);
  c.messages(data.messages, 'messages');
  c.links(data.links, 'links', SETTLED, ['kind', 'status', 'from', 'to']);
  c.violations(data.violations, 'violations');
  c.done();
  const notes = data as Annotations;
  const changes = new Map(Object.entries(notes.sessions ?? {}));
  const original = resolver(trace.sessions, c);
  const names = new Map([...changes].map(([key, change]) => [original({ session: key, turn: 1 }, `sessions["${key}"]`).session, change]));
  const renamed = trace.sessions.map(s => {
    const change = names.get(s.id);
    return change ? { ...s, ...change, ...(change.startedBy && { startedBy: original(change.startedBy, `sessions["${s.id}"].startedBy`) }) } : s;
  });
  const resolve = resolver(renamed, c, trace.sessions);
  const messages = (notes.messages ?? []).map((m, i) => ({ from: resolve(m.from, `messages[${i}].from`), to: resolve(m.to, `messages[${i}].to`) }));
  const links = (notes.links ?? []).map((l, i) => ({ ...l, from: resolve(l.from, `links[${i}].from`), to: resolve(l.to, `links[${i}].to`) }));
  const violations = resolveViolations(notes.violations ?? [], renamed, c, resolve);
  c.done();
  const settled = settle(renamed, [...trace.messages, ...messages], links, c);
  c.done();
  const answered = new Set(links.filter(l => l.status !== 'unsettled').map(l => l.id));
  const open = trace.unsettled?.filter(l => !answered.has(l.id));
  const replaced = new Set(violations.map(v => v.id));
  return resolveTrace(
    {
      ...trace,
      title: notes.title ?? trace.title,
      ...(notes.description !== undefined && { description: notes.description }),
      ...settled,
      violations: [...trace.violations.filter(v => !replaced.has(v.id)), ...violations],
      ...(open && { unsettled: open }),
    },
    c,
  );
}

const endsOf = (l: { from: TurnRef; to: SessionRef }) => [l.from.session, l.from.turn, l.to.session, l.to.turn].join('\n');

/** Puts confirmed links on the map and takes removed ones off it. Unsettled ones change nothing. */
function settle(sessions: Session[], all: SwarmTrace['messages'], links: LinkNote[], c: Checker) {
  const messages = new Map(all.map(m => [endsOf(m), m])), started = new Map(sessions.map(s => [s.id, s]));
  links.forEach((l, i) => {
    const child = started.get(l.to.session)!;
    if (l.status === 'confirmed') {
      if (l.kind === 'start') started.set(child.id, { ...child, startedBy: l.from });
      else messages.set(endsOf(l), { from: l.from, to: l.to as TurnRef });
    } else if (l.status === 'removed') {
      // An unsettled link that is turned down was never on the map, so there may be nothing to take off.
      const shown = l.kind === 'message' ? messages.delete(endsOf(l)) : child.startedBy?.session === l.from.session && (child.startedBy.turn ?? l.from.turn) === l.from.turn;
      if (shown && l.kind === 'start' && child.startedBy?.turn !== undefined) {
        const { startedBy: _, ...rest } = child;
        started.set(child.id, rest);
      }
      if (!shown && l.id === undefined) c.say(`links[${i}]`, 'there is no such link to remove');
    }
  });
  return { sessions: [...started.values()], messages: [...messages.values()] };
}
