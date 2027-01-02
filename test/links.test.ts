import assert from 'node:assert/strict';
import { test } from 'node:test';
import { annotate, parseTrace, TraceError } from '../src/check.ts';
import { draft } from '../src/draft.ts';
import { assemble } from '../src/recording.ts';
import type { RecordedSession, RecordedTurn } from '../src/recording.ts';

const turn = (kind: RecordedTurn['kind'], input: string, more: Partial<RecordedTurn> = {}): RecordedTurn => ({ kind, input, ...more });
const session = (id: string, turns: RecordedTurn[], more: Partial<RecordedSession> = {}): RecordedSession => ({ id, name: id, harness: 'test', turns, ...more });

/** Two calls give the same task, and the agent does not say which one started it. */
const twins = () =>
  assemble([
    session('lead', [turn('prompt', 'Go', { time: 1000 }), turn('subagent', 'a', { time: 2000, tasks: ['Count the plums'] }), turn('subagent', 'b', { time: 9000, tasks: ['Count the plums'] })]),
    session('worker', [turn('received', 'Count the plums', { time: 9500 }), turn('note', 'None', { time: 9900 })], { parent: { session: 'lead' } }),
  ]);

test('a start that fits two turns shows the agent only, and the likely turn goes into the draft', () => {
  const trace = twins();
  assert.deepEqual(trace.sessions[1]!.startedBy, { session: 'lead' });
  assert.deepEqual(trace.unsettled, [{ id: 'start:worker', kind: 'start', from: { session: 'lead', turn: 3 }, to: { session: 'worker' }, why: 'The recording names the agent that started this one but not the turn, and 2 turns gave exactly this task.' }]);
  assert.doesNotThrow(() => parseTrace(JSON.parse(JSON.stringify(trace))));
});

test('words that start alike or come at the right time settle nothing', () => {
  const trace = assemble([
    session('a', [turn('sent', 'x', { time: 1000, sent: [{ session: 'b', text: 'Stop the release' }] })]),
    session('b', [turn('prompt', 'Hi', { time: 500 }), turn('received', 'Stop the release, please', { time: 1500 })]),
  ]);
  assert.deepEqual(trace.messages, []);
  assert.equal(trace.unsettled?.[0]?.id, 'sent:a:1:1');
  assert.deepEqual(trace.unsettled?.[0]?.to, { session: 'b', turn: 2 });
});

test('a report that two turns could have written stays open', () => {
  const report = (time: number) => turn('received', 'Done', { time, reports: [{ session: 'b', text: 'Done' }] });
  const trace = assemble([
    session('a', [turn('prompt', 'Go', { time: 1 }), report(3000), report(6000)]),
    session('b', [turn('received', 'Go', { time: 1000 }), turn('note', 'Done', { time: 2500 }), turn('received', 'Again', { time: 4000 }), turn('note', 'Done', { time: 5000 })]),
  ]);
  assert.deepEqual(trace.messages, []);
  assert.deepEqual(trace.unsettled?.map(l => [(l.from).turn, l.to.turn]), [[2, 2], [4, 3]]);
});

test('a report without a name stays open when an agent is missing from the trace', () => {
  const lead = session('a', [turn('subagent', 'x', { time: 1, call: 'c', tasks: ['One', 'Two'] }), turn('received', 'Yes', { time: 9000, reports: [{ text: 'Yes', task: 'One', call: 'c' }] })]);
  const child = (id: string, task: string, said: string) => session(id, [turn('received', task, { time: 1000 }), turn('note', said, { time: 2000 })], { parent: { session: 'a' } });
  assert.equal(assemble([lead, child('b', 'One', 'Yes')]).messages.length, 0);
  assert.deepEqual(assemble([lead, child('b', 'One', 'Yes'), child('c', 'Two', 'No')]).messages, [{ from: { session: 'b', turn: 2 }, to: { session: 'a', turn: 2 } }]);
});

test('a message that failed or went to nobody in the trace leaves no link', () => {
  const trace = assemble([
    session('a', [turn('sent', 'x', { failed: true, sent: [{ session: 'b', text: 'Hi' }] }), turn('sent', 'y', { sent: [{ session: 'gone', text: 'Hi' }] })]),
    session('b', [turn('prompt', 'Hi'), turn('received', 'Hi')]),
  ]);
  assert.deepEqual([trace.messages, trace.unsettled], [[], undefined]);
});

test('the draft changes nothing until a link is confirmed, corrected or removed', () => {
  const trace = twins(), notes = draft(trace, { title: 'Mine' });
  assert.equal(notes.title, 'Mine');
  const untouched = annotate(trace, notes);
  assert.deepEqual(untouched.sessions[1]!.startedBy, { session: 'lead' });
  assert.equal(untouched.unsettled!.length, 1);

  const link = notes.links![0]!;
  const confirmed = annotate(trace, { links: [{ ...link, status: 'confirmed' }] });
  assert.deepEqual([confirmed.sessions[1]!.startedBy, confirmed.unsettled], [{ session: 'lead', turn: 3 }, []]);
  const corrected = annotate(trace, { links: [{ ...link, status: 'confirmed', from: { session: 'lead', turn: 2 } }] });
  assert.deepEqual(corrected.sessions[1]!.startedBy, { session: 'lead', turn: 2 });
  const refused = annotate(trace, { links: [{ ...link, status: 'removed' }] });
  assert.deepEqual([refused.sessions[1]!.startedBy, refused.unsettled], [{ session: 'lead' }, []]);
});

test('running the draft again keeps decisions and adds only what is new', () => {
  const trace = twins(), decided = { links: [{ ...draft(trace).links![0]!, status: 'removed' as const }] };
  assert.deepEqual(draft(trace, decided).links, decided.links);
});

test('a recorded link can be removed, and one that is not there is reported', () => {
  const trace = assemble([session('a', [turn('sent', 'x', { sent: [{ id: 'm' }] }), turn('subagent', 'y', { call: 'c' })]), session('b', [turn('received', 'x', { arrived: 'm' })], { parent: { session: 'a', call: 'c' } })]);
  const message = { from: { session: 'a', turn: 1 }, to: { session: 'b', turn: 1 } }, start = { from: { session: 'a', turn: 2 }, to: { session: 'b' } };
  assert.deepEqual([trace.messages, trace.sessions[1]!.startedBy], [[message], start.from]);
  const less = annotate(trace, { links: [{ kind: 'message', status: 'removed', ...message }, { kind: 'start', status: 'removed', ...start }] });
  assert.deepEqual([less.messages, less.sessions[1]!.startedBy], [[], undefined]);
  assert.throws(() => annotate(trace, { links: [{ kind: 'message', status: 'removed', from: { session: 'a', turn: 2 }, to: { session: 'b', turn: 1 } }] }), (e: TraceError) => /links\[0\]: there is no such link/.test(e.message));
  assert.throws(() => annotate(trace, { links: [{ kind: 'message', status: 'maybe', ...start }] }), (e: TraceError) => /"status" must be one of/.test(e.message) && /"turn" is missing/.test(e.message));
});

test('an answer that names the message it answers leads to the agent that read it', () => {
  const ask = session('a', [turn('sent', 'x', { sent: [{ id: 'm1' }] }), turn('received', '{}', { reports: [{ answers: 'm1', text: 'Yes' }] })]);
  const other = session('c', [turn('received', 'Hm'), turn('note', 'Yes')]);
  assert.deepEqual(assemble([ask, session('b', [turn('received', 'Well?', { arrived: 'm1' }), turn('note', 'Yes')]), other]).messages, [{ from: { session: 'a', turn: 1 }, to: { session: 'b', turn: 1 } }, { from: { session: 'b', turn: 2 }, to: { session: 'a', turn: 2 } }]);
  const twice = assemble([ask, session('b', [turn('received', 'Well?', { arrived: 'm1' }), turn('note', 'Yes'), turn('note', 'Yes')]), other]);
  assert.equal(twice.messages.length, 1);
  assert.equal(twice.unsettled?.length, 1);
});

test('an alias stands for the one session that has it, and for none when two share it', () => {
  const lead = session('a', [turn('sent', 'x', { sent: [{ session: 'run-7', text: 'Stop' }] })]);
  const child = (id: string) => session(id, [turn('prompt', 'Go'), turn('received', 'Stop')], { alias: 'run-7' });
  assert.deepEqual(assemble([lead, child('b')]).messages, [{ from: { session: 'a', turn: 1 }, to: { session: 'b', turn: 2 } }]);
  assert.deepEqual(assemble([lead, child('b'), child('c')]).messages, []);
});

test('a call id that repeats in several sessions counts only in the one that is named', () => {
  const lead = (id: string) => session(id, [turn('prompt', 'Ask.'), turn('subagent', 'go', { call: 'call_0', tasks: ['Look it up.'] })]);
  const kid = (id: string, parent: object) => session(id, [turn('received', 'Something else.'), turn('note', 'Done.')], { parent } as Partial<RecordedSession>);
  const trace = assemble([lead('a'), lead('b'), kid('a-1', { session: 'a', call: 'call_0' }), kid('b-1', { session: 'b', call: 'call_0' })]);
  const starts = Object.fromEntries(trace.sessions.map(s => [s.id, s.startedBy]));
  assert.deepEqual([starts['a-1'], starts['b-1']], [{ session: 'a', turn: 2 }, { session: 'b', turn: 2 }]);

  const twice = session('c', [turn('prompt', 'Ask.'), turn('subagent', 'go', { call: 'call_0' }), turn('subagent', 'go again', { call: 'call_0' })]);
  const open = assemble([twice, kid('c-1', { session: 'c', call: 'call_0' })]);
  assert.deepEqual(open.sessions.find(s => s.id === 'c-1')!.startedBy, { session: 'c' });
  assert.equal(open.unsettled?.length, 1);
});
