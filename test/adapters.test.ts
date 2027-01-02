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
    assert.deepEqual(starts.map(s => s.turn!).sort(), c.started);
    for (const s of starts) assert.equal(trace.sessions.find(q => q.id === s.session)!.turns[s.turn! - 1]!.kind, 'subagent');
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

/**
 * Real runs in which agents write to each other, each link compared by hand with the raw files. Names are cut to fit.
 * They hold what makes links hard: agents with the same task, agents that report more than once, messages that never arrived.
 */
const LINKS: Record<string, { starts: string[]; messages: string[] }> = {
  claude: {
    starts: ['lead 2 > Alpha', 'lead 3 > Beta', 'lead 4 > Gamma: send', 'lead 5 > Delta: await', 'lead 2 > Delta: sleep', 'lead 3 > Gamma: relay'],
    messages: [
      'lead 7 > Alpha 4', 'lead 8 > Beta 4', 'Alpha 3 > lead 9', 'Beta 3 > lead 11', 'Alpha 6 > lead 12', 'Gamma: send 6 > lead 13', 'Beta 6 > lead 14', 'Delta: await 3 > lead 16',
      'Gamma: relay 4 > Delta: sleep 4', 'Gamma: relay 5 > lead 5', 'Gamma: relay 6 > lead 7', 'Delta: sleep 5 > lead 9',
    ],
  },
  codex: {
    starts: ['lead 3 > alpha', 'lead 4 > beta', 'lead 5 > gamma', 'lead 13 > delta', 'lead 3 > delta (2)', 'lead 4 > gamma (2)'],
    messages: [
      'lead 9 > alpha 5', 'lead 10 > beta 5', 'alpha 3 > lead 8', 'beta 3 > lead 7', 'alpha 7 > lead 11', 'beta 7 > lead 12', 'gamma 7 > lead 15', 'gamma 8 > lead 16', 'delta 3 > lead 18',
      'gamma (2) 3 > delta (2) 3', 'gamma (2) 4 > lead 6', 'gamma (2) 5 > lead 7', 'delta (2) 4 > lead 9',
    ],
  },
  grok: {
    starts: ['lead 3 > Find out', 'lead 4 > Find Out', 'lead 5 > Read hours'],
    messages: ['Find out 3 > lead 6', 'Find Out 3 > lead 6', 'Read hours 3 > lead 6', 'lead 8 > Find out 4', 'lead 9 > Find Out 4', 'Find out 6 > lead 12', 'Find Out 6 > lead 12'],
  },
  pi: {
    starts: ['lead 3 > scout', 'lead 3 > scout', 'lead 3 > scout', 'lead 5 > scout', 'lead 7 > scout', 'lead 7 > worker'],
    messages: ['scout 4 > lead 3', 'scout 3 > lead 3', 'scout 4 > lead 3', 'scout 3 > lead 5', 'scout 4 > lead 7', 'worker 4 > lead 7'],
  },
  hermes: {
    starts: ['lead 3 > Read stock', 'lead 3 > Read stock', 'lead 3 > Read hours', 'lead 5 > Read prices', 'lead 7 > Read stock'],
    messages: ['Read prices 4 > lead 9', 'Read stock 4 > lead 11', 'Read stock 3 > lead 13', 'Read stock 3 > lead 13', 'Read hours 4 > lead 13'],
  },
};

for (const [format, expected] of Object.entries(LINKS))
  test(`${format}: every link between agents that write to each other`, async () => {
    const { trace } = await load([fixture(`${format}-messages`)]);
    const short = ['Alpha', 'Beta', 'Gamma: send', 'Gamma: relay', 'Delta: await', 'Delta: sleep', 'Find out', 'Find Out', 'Read hours', 'Read stock', 'Read prices'];
    const names = new Map(trace.sessions.map(s => [s.id, !s.startedBy ? 'lead' : format === 'pi' ? s.role! : short.find(n => s.name.startsWith(n)) ?? s.name]));
    const end = (r: { session: string; turn?: number }) => `${names.get(r.session)} ${r.turn}`;
    assert.deepEqual(trace.sessions.flatMap(s => (s.startedBy ? [`${end(s.startedBy)} > ${names.get(s.id)}`] : [])).sort(), expected.starts.sort());
    assert.deepEqual(trace.messages.map(m => `${end(m.from)} > ${end(m.to)}`).sort(), expected.messages.sort());
    assert.equal(trace.unsettled, undefined);
    assert.doesNotThrow(() => parseTrace(JSON.parse(JSON.stringify(trace))));
  });
