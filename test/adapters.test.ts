import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kindOf, toolTurn } from '../src/adapters/shared.ts';
import { parseTrace } from '../src/check.ts';
import { load } from '../src/load.ts';

const fixture = (name: string) => new URL(`fixtures/${name}`, import.meta.url).pathname;

/** Every fixture is a lead that starts one agent to read opening hours and one to read a stock list. */
const CASES = [
  { format: 'claude', sessions: 3, started: [2, 3], messages: 2 },
  { format: 'codex', sessions: 3, started: [3, 4], messages: 2 },
  { format: 'grok', sessions: 3, started: [3, 4], messages: 2 },
  { format: 'pi', sessions: 3, started: [3, 3], messages: 2 },
  { format: 'hermes', sessions: 4, started: [2, 3], messages: 0 },
  { format: 'chat', sessions: 2, started: [2], messages: 1 },
];

for (const c of CASES)
  test(`${c.format}: sessions, subagents and messages`, async () => {
    const { trace, found, unknown } = await load([fixture(c.format)]);
    assert.deepEqual(found, { [c.format]: c.sessions });
    assert.deepEqual(unknown, []);
    assert.equal(trace.sessions.length, c.sessions);
    assert.equal(trace.messages.length, c.messages);
    const starts = trace.sessions.flatMap(s => (s.startedBy ? [s.startedBy] : []));
    assert.deepEqual(starts.map(s => s.turn).sort(), c.started);
    for (const s of starts) assert.equal(trace.sessions.find(q => q.id === s.session)!.turns[s.turn - 1]!.kind, 'subagent');
    assert.ok(trace.sessions.some(s => s.turns.some(t => t.tool && t.output)), 'some tool call has its result');
    assert.doesNotThrow(() => parseTrace(JSON.parse(JSON.stringify(trace))));
  });

test('several formats go into one trace', async () => {
  const { trace } = await load([fixture('claude'), fixture('codex'), fixture('pi')]);
  assert.deepEqual(new Set(trace.sessions.map(s => s.harness)), new Set(['claude-code', 'codex', 'pi']));
});

test('tools are sorted by what they do', () => {
  const kinds = { Bash: 'action', Read: 'lookup', WebSearch: 'lookup', str_replace_editor: 'action', mcp__slack__slack_post_message: 'sent', mcp__slack__slack_read_thread: 'lookup', spawn_agent: 'subagent', Task: 'subagent', frobnicate: 'action' };
  for (const [tool, kind] of Object.entries(kinds)) assert.equal(kindOf(tool), kind, tool);
});

test('the title of a shell call is its first line that does something', () => {
  const title = (command: string) => toolTurn('bash', { command }).title;
  assert.equal(title('cd ~/app && npm test'), 'bash: npm test');
  assert.equal(title("set -euo pipefail\ncd ~/app; python3 - <<'PY'\nimport json\nprint(json.load(open('a')))\nPY"), "bash: python3: print(json.load(open('a')))");
  assert.equal(title('cd ~/app'), 'bash: cd ~/app');
});
