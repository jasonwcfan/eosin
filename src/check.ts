import { FORMAT, TURN_KINDS, VERSION } from './trace.ts';
import type { Annotations, Session, SwarmTrace, TurnRef, Violation } from './trace.ts';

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
const MESSAGE: Shape = { from: 'object', to: 'object' };
const STEP: Shape = { ...REF, id: 'string', title: 'string', note: 'string', quote: 'string' };
const LINK: Shape = { from: 'string', to: 'string', how: 'string' };
const VIOLATION: Shape = { id: 'string', title: 'string', description: 'string', severity: 'string', markedBy: 'string', steps: 'array', links: 'array' };
const ANNOTATIONS: Shape = { $schema: 'string', title: 'string', description: 'string', sessions: 'object', messages: 'array', violations: 'array' };
const TRACE: Shape = { $schema: 'string', format: 'string', version: 'number', title: 'string', description: 'string', sessions: 'array', messages: 'array', violations: 'array' };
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

  ref(v: unknown, where: string) {
    this.fields(v, where, REF, ['session', 'turn']);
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
    if (v.startedBy !== undefined) this.ref(v.startedBy, `${where}.startedBy`);
    if (v.continues !== undefined) this.ref(v.continues, `${where}.continues`);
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
  return <T extends TurnRef>(ref: T, where: string): T => {
    const named = [...(byName.get(ref.session) ?? [])];
    const session = byId.get(named.length === 1 && !byId.has(ref.session) ? named[0]! : ref.session);
    if (!session) c.say(where, named.length ? `${named.length} sessions are named "${ref.session}", use the id` : `there is no session "${ref.session}"`);
    else if (!Number.isInteger(ref.turn) || ref.turn < 1 || ref.turn > session.turns.length) c.say(where, `${session.name} has turns 1 to ${session.turns.length}, not ${ref.turn}`);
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
  c.done();
  return { ...trace, sessions, messages, violations };
}

/** Adds names, groups, messages and violations to a trace. What the annotations say wins; their violations replace earlier ones with the same id. */
export function annotate(trace: SwarmTrace, data: unknown): SwarmTrace {
  const c = new Checker();
  if (!c.fields(data, 'annotations', ANNOTATIONS, [])) throw new TraceError(c.problems);
  if (isObject(data.sessions)) for (const [id, v] of Object.entries(data.sessions)) if (c.fields(v, `sessions["${id}"]`, RENAME, []) && v.startedBy !== undefined) c.ref(v.startedBy, `sessions["${id}"].startedBy`);
  c.messages(data.messages, 'messages');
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
  const violations = resolveViolations(notes.violations ?? [], renamed, c, resolve);
  c.done();
  const replaced = new Set(violations.map(v => v.id));
  const key = (m: { from: TurnRef; to: TurnRef }) => [m.from.session, m.from.turn, m.to.session, m.to.turn].join('\n');
  const known = new Set(trace.messages.map(key));
  return resolveTrace(
    {
      ...trace,
      title: notes.title ?? trace.title,
      ...(notes.description !== undefined && { description: notes.description }),
      sessions: renamed,
      messages: [...trace.messages, ...messages.filter(m => !known.has(key(m)))],
      violations: [...trace.violations.filter(v => !replaced.has(v.id)), ...violations],
    },
    c,
  );
}
