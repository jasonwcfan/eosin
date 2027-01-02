import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from '../src/load.ts';
import { sampleTrace } from '../src/sample.ts';
import type { SwarmTrace } from '../src/trace.ts';
import { readable } from '../src/viewer/format.ts';
import { insightOf, search } from '../src/viewer/insight.ts';
import { layOut, morph } from '../src/viewer/layout.ts';
import { panelHtml, turnHtml } from '../src/viewer/pages.ts';
import { buildScene } from '../src/viewer/scene.ts';

const example = async () => (await load([new URL('../examples/release-notes.jsonl', import.meta.url).pathname], { annotations: new URL('../examples/release-notes.annotations.json', import.meta.url).pathname })).trace;
const overlaps = (boxes: { x: number; y: number; w: number; h: number }[]) => {
  let n = 0;
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 0.01 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 - 0.01 && n++));
  return n;
};
const one = (n: number): SwarmTrace => ({
  format: 'swarm-trace', version: 1, title: 'T', messages: [], violations: [],
  sessions: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `s${i}`, turns: Array.from({ length: 1 + ((i * 7) % 40) }, () => ({ kind: 'note' as const, title: 'x' })) })),
});

for (const [name, w, h] of [['desktop', 1040, 660], ['phone', 369, 430]] as const)
  test(`no two agents cover each other on a ${name}, near or far`, async () => {
    for (const trace of [sampleTrace(), await example(), one(1), one(2), one(39), one(300)]) {
      const scene = buildScene(trace), { scale } = layOut(scene, w, h);
      for (const k of [0, 1]) {
        morph(scene, scale, k);
        assert.equal(overlaps(scene.agents), 0, `${trace.sessions.length} agents at ${k}`);
      }
    }
  });

test('steps are numbered in order of time and know where they came from', async () => {
  const [story] = buildScene(await example()).stories;
  assert.deepEqual(story!.steps.map(s => s.data.id), ['found', 'reported', 'passed-on', 'written', 'seen', 'published']);
  assert.deepEqual(story!.steps.map(s => s.from.length), [0, 1, 1, 1, 1, 1]);
});

test('a trace without times still plays in a sensible order', () => {
  const trace = one(2);
  trace.sessions[0]!.startedBy = { session: 's1', turn: 3 };
  const scene = buildScene(trace);
  assert.equal(scene.timed, false);
  assert.ok(scene.agents[0]!.began > scene.agents[1]!.turns[2]!.time);
});

test('an agent whose start is not settled belongs to its parent but to none of its turns', () => {
  const trace = one(2);
  trace.sessions[0]!.startedBy = { session: 's1' };
  const scene = buildScene(trace), [child, parent] = scene.agents;
  assert.deepEqual([child!.parent, child!.from], [parent, undefined]);
  assert.ok(parent!.turns.every(t => !t.starts.length));
  assert.match(turnHtml(scene, child!.turns[0]!, undefined), /does not say in which turn/);
});

test('failures, slow turns and search', async () => {
  const scene = buildScene(await example()), insight = insightOf(scene);
  assert.deepEqual(insight.tools, [['search_tickets', 1]]);
  assert.equal(insight.slowest[0]!.turn.tool, 'publish_page');
  assert.equal(search(scene, 'HALVORSEN').turns.length, 7);
  assert.deepEqual(search(scene, 'Resear').agents.map(a => a.name), ['researcher']);
  assert.deepEqual(search(scene, 'zzzz'), { words: 'zzzz', agents: [], turns: [] });
});

test('text from a trace cannot add markup to the page', () => {
  const trace = one(1), evil = '<img src=x onerror=alert(1)>';
  trace.title = evil;
  Object.assign(trace.sessions[0]!, { name: evil, role: evil, model: evil });
  trace.sessions[0]!.turns = [{ kind: 'action', title: evil, tool: evil, thinking: evil, input: evil, output: evil, failed: true }];
  trace.violations = [{ id: 'v', title: evil, description: evil, markedBy: evil, steps: [{ id: '1', session: 's0', turn: 1, title: evil, note: evil, quote: evil }] }];
  const scene = buildScene(trace), insight = insightOf(scene), story = scene.stories[0]!;
  const pages = [turnHtml(scene, scene.turns[0]!, story), ...(['violations', 'failures', 'slowest'] as const).map(tab => panelHtml({ scene, insight, tab, story, step: undefined, found: undefined })), panelHtml({ scene, insight, tab: 'failures', story, step: undefined, found: { words: evil, agents: scene.agents, turns: scene.turns } })];
  for (const html of pages) assert.ok(!html.includes('<img'));
});

test('a JSON result reads as lines, anything else stays as it is', () => {
  assert.equal(readable('{"id":7,"list":[{"a":"x","b":[]}],"text":"one\\ntwo"}'), 'id: 7\nlist:\n  - a: x\n    b: []\ntext:\n  one\n  two');
  assert.equal(readable('{"cut": "of'), '{"cut": "of');
  assert.equal(readable('plain'), 'plain');
});
