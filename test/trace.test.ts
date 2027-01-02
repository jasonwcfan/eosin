import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { annotate, parseTrace, TraceError } from '../src/check.ts';
import { sampleTrace } from '../src/sample.ts';
import type { SwarmTrace } from '../src/trace.ts';

const small = (): SwarmTrace => ({
  format: 'swarm-trace', version: 1, title: 'Two agents', messages: [], violations: [],
  sessions: [
    { id: 'a', name: 'lead', turns: [{ kind: 'prompt', title: 'Go', input: 'Go on then' }, { kind: 'subagent', title: 'Starts b' }] },
    { id: 'b', name: 'worker', startedBy: { session: 'a', turn: 2 }, turns: [{ kind: 'received', title: 'Go' }] },
  ],
});
const problems = (run: () => unknown): string[] => {
  try {
    run();
  } catch (e) {
    if (e instanceof TraceError) return e.problems;
    throw e;
  }
  return [];
};
const violation = (steps: object[], links: object[] = []) => ({ violations: [{ id: 'v', title: 'V', steps, links }] });

test('the sample trace is valid, large and the same every time', () => {
  const trace = sampleTrace();
  assert.ok(trace.sessions.length > 1000);
  assert.doesNotThrow(() => parseTrace(trace));
  assert.equal(JSON.stringify(trace), JSON.stringify(sampleTrace()));
});

test('annotations rename, group, and find sessions by either name', () => {
  const trace = annotate(small(), { title: 'T', sessions: { worker: { name: 'reader', group: 'G' } }, messages: [{ from: { session: 'reader', turn: 1 }, to: { session: 'lead', turn: 2 } }], ...violation([{ id: '1', session: 'worker', turn: 1, title: 'x' }]) });
  assert.equal(trace.title, 'T');
  assert.deepEqual([trace.sessions[1]!.name, trace.sessions[1]!.group], ['reader', 'G']);
  assert.deepEqual(trace.messages, [{ from: { session: 'b', turn: 1 }, to: { session: 'a', turn: 2 } }]);
  assert.equal(trace.violations[0]!.steps[0]!.session, 'b');
});

test('a violation with the same id replaces the earlier one', () => {
  const step = { id: '1', session: 'a', turn: 1, title: 'x' };
  const once = annotate(small(), violation([step]));
  const twice = annotate(once, violation([{ ...step, turn: 2 }]));
  assert.equal(twice.violations.length, 1);
  assert.equal(twice.violations[0]!.steps[0]!.turn, 2);
});

test('mistakes in annotations are all named with their place', () => {
  const found = problems(() => annotate(small(), violation([{ id: '1', session: 'a', turn: 9, title: 'x' }, { id: '2', session: 'nobody', turn: 1, title: 'x' }, { id: '3', session: 'a', turn: 1, title: 'x', quote: 'never said' }])));
  assert.equal(found.length, 3);
  assert.match(found[0]!, /violations\[0\]\.steps\[0\].*turns 1 to 2, not 9/);
  assert.match(found[1]!, /no session "nobody"/);
  assert.match(found[2]!, /quote does not appear/);
  assert.match(problems(() => annotate(small(), violation([{ id: '1', session: 'a', turn: 1, title: 'x' }], [{ from: '1', to: '7' }])))[0]!, /not the id of a step/);
  assert.match(problems(() => annotate(small(), { violation: [] }))[0]!, /unknown field "violation"/);
});

test('a broken trace is refused', () => {
  assert.match(problems(() => parseTrace({ format: 'other' }))[0]!, /not a swarm trace/);
  assert.match(problems(() => parseTrace({ ...small(), version: 2 }))[0]!, /version 1, not 2/);
  const loop = small();
  loop.sessions[0]!.startedBy = { session: 'b', turn: 1 };
  assert.match(problems(() => parseTrace(loop)).join(), /started itself/);
});

test('the examples in the documentation are valid', () => {
  const blocks = (path: string) => [...readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').matchAll(/```json\n([\s\S]*?)```/g)].map(m => JSON.parse(m[1]!) as Record<string, unknown>);
  assert.doesNotThrow(() => parseTrace(blocks('docs/format.md')[0]));
  const run = small();
  run.sessions = ['lead', 'a1b2c3'].map(id => ({ id, name: id, turns: Array.from({ length: 5 }, () => ({ kind: 'note' as const, title: 'copied exactly from the turn' })) }));
  assert.doesNotThrow(() => annotate(run, blocks('AGENTS.md')[0]));
});

test('the schemas name the same fields as the checker', () => {
  const schema = (name: string) => JSON.parse(readFileSync(new URL(`../schema/${name}.schema.json`, import.meta.url), 'utf8')) as { properties: object; $defs: Record<string, { properties: object }> };
  const known = (run: () => unknown) => /known: (.*)\)/.exec(problems(run)[0]!)![1]!.split(', ').sort();
  const trace = schema('swarm-trace'), notes = schema('annotations'), odd = { odd: 1 };
  const names = (o: object) => Object.keys(o).sort();
  assert.deepEqual(known(() => parseTrace({ ...small(), ...odd })), names(trace.properties));
  assert.deepEqual(known(() => annotate(small(), odd)), names(notes.properties));
  const first = small();
  Object.assign(first.sessions[0]!, odd);
  assert.deepEqual(known(() => parseTrace(first)), names(trace.$defs.session!.properties));
  const second = small();
  Object.assign(second.sessions[0]!.turns[0]!, odd);
  assert.deepEqual(known(() => parseTrace(second)), names(trace.$defs.turn!.properties));
  const ends = { kind: 'message', from: { session: 'a', turn: 1 }, to: { session: 'b', turn: 1 }, ...odd };
  assert.deepEqual(known(() => annotate(small(), { links: [{ status: 'confirmed', ...ends }] })), names(notes.$defs.linkNote!.properties));
  assert.deepEqual(known(() => parseTrace({ ...small(), unsettled: [{ id: '1', why: 'x', ...ends }] })), names(trace.$defs.unsettled!.properties));
  for (const s of [trace, notes]) {
    assert.deepEqual(known(() => annotate(small(), { violations: [{ id: 'v', title: 'V', steps: [{ id: '1', session: 'a', turn: 1, title: 'x' }], ...odd }] })), names(s.$defs.violation!.properties));
    assert.deepEqual(known(() => annotate(small(), violation([{ id: '1', session: 'a', turn: 1, title: 'x', ...odd }]))), names(s.$defs.step!.properties));
  }
});
