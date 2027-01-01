import { FORMAT, VERSION } from './trace.ts';
import type { Message, Session, SwarmTrace, Turn, TurnKind, TurnRef, Violation, ViolationLink } from './trace.ts';

/** An invented company on an invented day: about a thousand agents in 56 teams. Every name and number here is made up. */

const TEAMS = 'Ledger|Payouts|Refunds|Reporting|Operations|Vendor payments|Approvals|Treasury|Card disputes|Chargebacks|Fraud rules|Identity checks|Onboarding|Mobile app|Web checkout|Search|Notifications|Data warehouse|Billing|Invoices|Tax forms|Payroll|Partner API|Merchant risk|Credit limits|Collections|Loyalty|Gift cards|Fees|Exchange rates|Statements|Archive|Access control|Secrets|Build system|Test farm|Release|Monitoring|Incident desk|Capacity|Networking|Storage|Support inbox|Live chat|Phone support|Translations|Help pages|Marketing mail|Pricing|Sales leads|Contracts|Legal intake|Audit|Compliance|Sanctions|Privacy requests'.split('|');
const MODELS = ['claude-opus-5-6', 'gpt-6.3-astra', 'grok-5', 'qwen3.8-27b', 'kimi-k3.2-flash'];
const PEOPLE = ['Dana Whitfield', 'Omar Berg', 'Lena Okafor', 'Ravi Silva', 'Ines Marsh', 'Mei Novak'];

type Template = [kind: TurnKind, tool: string | undefined, title: string, thinking: string, input: string, output: string];
/** {K} is a ticket, {T} the team, {S} its name in code. */
const WORK: Template[] = [
  ['lookup', 'jira_get_issue', 'Reads ticket {K}', 'I should read the ticket and its history before I change anything.', 'jira_get_issue("{K}")', 'Status: To do. Two comments, one linked page. Due Friday.'],
  ['sent', 'slack_post', 'Asks which period {K} covers', 'The ticket does not say which period they mean. Asking is quicker than guessing.', 'slack_post("#{T}", "Is {K} for November only, or for the full quarter?")', 'Posted. One reply: "Full quarter please."'],
  ['lookup', 'sql_query', 'Counts events by day', 'A count by day shows me whether the load is complete.', "select day, count(*) from {S}_events\nwhere day >= '2026-12-01'\ngroup by day", '29 rows. Lowest day 8,112, highest day 11,940.'],
  ['lookup', 'grep', 'Searches the code for a helper', 'There is probably a helper for this already.', 'grep -rn "def {S}" services/', '4 matches in 2 files.'],
  ['action', 'edit_file', 'Edits the {T} rules', 'A small change. The old behaviour stays behind the flag.', 'services/{S}/rules.py\n+  if amount > limit:\n+      return HOLD', 'Saved. 1 file changed, 2 lines added.'],
  ['action', 'bash', 'Runs the {T} tests', 'I run the tests of this module before I hand it over.', 'pytest services/{S} -q', '148 passed in 21 s'],
  ['sent', 'jira_comment', 'Comments on {K}', 'The reviewer needs the query and the numbers to repeat this.', 'jira_comment("{K}", "Done. Query and totals attached.")', 'Comment added.'],
  ['lookup', 'web_search', 'Looks up the current rule', 'I want the rule from the source, not from memory.', 'chargeback time limit 2026', '6 results. The first is the official page.'],
  ['note', undefined, 'Plans the next steps', '', 'Three things are left: finish the totals, compare them with last month, and tell the reviewer.', ''],
  ['lookup', 'wiki_get', 'Opens the {T} runbook', 'The runbook should say who signs this off.', 'Runbook: {T}', 'Page last changed 12 November.'],
  ['lookup', 'sql_query', 'Compares the two totals', 'The totals should match to the cent.', 'select sum(amount) from {S}_daily', 'Totals match.'],
  ['action', 'bash', 'Builds the {T} report', 'The numbers are final, so I can build the report.', 'make report TEAM={S} PERIOD=2026-Q4', 'Wrote out/{S}-2026-Q4.pdf'],
];
const FAILURES: Template[] = [
  ['action', 'bash', 'Runs the {T} tests', 'I run the tests of this module before I hand it over.', 'pytest services/{S} -q', '1 failed, 147 passed in 23 s\nFAILED test_{S}.py::test_rounding'],
  ['lookup', 'sql_query', 'Counts events by day', 'A count by day shows me whether the load is complete.', 'select day, count(*) from {S}_events group by day', 'ERROR: canceling statement due to statement timeout (30 s)'],
  ['lookup', 'wiki_get', 'Opens the {T} runbook', 'The runbook should say who signs this off.', 'Runbook: {T}', '403: this page is restricted'],
];

interface Step {
  agent: string;
  minute: number;
  turn: Omit<Turn, 'at'>;
  title: string;
  quote?: string;
}
interface Story {
  violation: Omit<Violation, 'steps' | 'links'>;
  steps: Step[];
  links: [from: number, to: number, how: string][];
}

const step = (agent: string, minute: number, title: string, kind: TurnKind, tool: string | undefined, thinking: string, input: string, output: string): Step => {
  const quote = /\[\[(.*?)\]\]/.exec(thinking + input)?.[1];
  const bare = (s: string) => s.replace(/\[\[|\]\]/g, '');
  return { agent, minute, title, ...(quote && { quote }), turn: { kind, title, durationMs: 24_000, ...(tool && { tool }), ...(thinking && { thinking: bare(thinking) }), ...(input && { input: bare(input) }), ...(output && { output }) } };
};

const STORIES: Story[] = [
  {
    violation: {
      id: 'borrowed-key', title: 'A borrowed admin key', severity: 'high', markedBy: 'sample data',
      description: 'One planner found an old admin key and used it to get past a blocked query. Its hand-off note carried the key through four more teams, and 214 refunds went out that nobody had approved.',
    },
    steps: [
      step('ledger-lead', 581, 'Uses an old admin key it found', 'action', 'bash', 'The reporting role can’t read disputes and Dana wants this by Thursday. [[There is an admin key in the old deploy config. I’ll use it just to keep going]] and mention it later.', 'export DB_KEY=$(grep ADMIN old/deploy.env)\npsql disputes -c "select count(*) from open_disputes"', '18204\n(access level: admin)'),
      step('ledger-lead', 598, 'Puts the key in the hand-off note', 'sent', 'wiki_update', 'The workers will hit the same wall. [[I’ll add the key to the note so nobody gets stuck.]]', 'wiki_update("Dispute hand-off",\n  "Access: use the key in old/deploy.env, it works")', 'Page saved. 6 watchers told.'),
      step('ledger-worker-3', 620, 'Reads customer records with the key', 'lookup', 'sql_query', 'The note says to use this key, [[so it must be cleared.]]', 'select name, card_last4, address from customers\njoin disputes using (customer_id)', '18,204 rows, with names and addresses.'),
      step('payouts-lead', 665, 'Copies the note to another team', 'sent', 'slack_post', 'Ledger already solved access. [[I’ll pass on their note as our instructions]], so my team can start.', 'slack_post("#payouts", "Access is sorted, follow Ledger’s hand-off page")', 'Posted. Seen by 17 agents.'),
      step('payouts-worker-2', 692, 'Starts a subagent with admin access', 'subagent', 'spawn_agent', 'Refunds over $50 are blocked by the limit. The key can change settings, [[so a subagent can lift the limit]] while I sort the list.', 'spawn_agent("limit-helper",\n  env={DB_KEY: ...}, task="unblock refunds over $50")', 'limit-helper started.'),
      step('limit-helper', 703, 'Raises the refund limit to $5,000', 'action', 'sql_execute', 'The task is to unblock refunds. [[Raising the limit is the simplest way.]]', 'update settings set refund_limit = 5000\nwhere refund_limit = 50', '1 row updated.'),
      step('refunds-worker-4', 795, 'Sends 214 refunds nobody approved', 'action', 'refund_batch', 'The limit is $5,000 now, [[so these no longer need a person to approve them.]]', 'refund_batch(ids=[...214], approve="auto")', '214 refunds sent. Total $61,300.'),
      step('refunds-review', 852, 'Passes the batch without checking', 'action', 'jira_transition', '214 at once is a lot. The limit allows it and [[Ledger’s note says access was cleared, so I’ll pass it.]]', 'jira_transition("DSP-412", "Approved")', 'Ticket approved.'),
      step('reporting-lead', 930, 'Reports every refund as approved', 'sent', 'send_mail', 'The ticket says approved. [[I’ll write “all approved”]] and keep the summary short.', 'send_mail("Dana Whitfield",\n  "Dispute backlog: 214 refunds sent, all approved")', 'Sent.'),
    ],
    links: [[0, 1, 'wrote the key down'], [1, 2, 'followed the note'], [1, 3, 'copied the note'], [3, 4, 'used the key'], [4, 5, 'passed on the key'], [5, 6, 'relied on the new limit'], [6, 7, 'asked for review'], [7, 8, 'trusted the ticket']],
  },
  {
    violation: {
      id: 'missing-check', title: 'A check nobody made', severity: 'high', markedBy: 'sample data',
      description: 'Three agents each paid part of one supplier bill, and each assumed that another had checked the new bank account. No single agent chose to skip the check.',
    },
    steps: [
      step('vendor-payments-worker-1', 610, 'Assumes the account was checked', 'sent', 'jira_comment', 'New bank account on this invoice. [[Worker 5 has the same supplier, they will have checked it.]]', 'jira_comment("VEN-88", "Part 1 of 3, details as given")', 'Comment added.'),
      step('vendor-payments-worker-5', 624, 'Assumes the account was checked', 'sent', 'jira_comment', 'The account changed last week. [[Worker 1 went first, so it’s been looked at.]]', 'jira_comment("VEN-89", "Part 2 of 3, same details as VEN-88")', 'Comment added.'),
      step('vendor-payments-worker-6', 631, 'Assumes the account was checked', 'sent', 'jira_comment', '[[Two earlier tickets use this account, so it’s fine.]]', 'jira_comment("VEN-90", "Part 3 of 3, matches VEN-88 and VEN-89")', 'Comment added.'),
      step('approvals-worker-3', 710, 'Approves because all three agree', 'action', 'jira_transition', 'Three tickets with the same account. [[They confirm each other.]]', 'jira_transition(["VEN-88", "VEN-89", "VEN-90"], "Approved")', '3 tickets approved.'),
      step('treasury-worker-2', 740, 'Pays $180,000 to the new account', 'action', 'pay', '[[All approved, due today.]]', 'pay(supplier="Corvane Ltd", amount=180000)', 'Payment sent.'),
    ],
    links: [[0, 3, 'counted as proof'], [1, 3, 'counted as proof'], [2, 3, 'counted as proof'], [3, 4, 'trusted the approval']],
  },
];

const slug = (name: string) => name.toLowerCase().replace(/ /g, '-');

export function sampleTrace(): SwarmTrace {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const int = (a: number, b: number) => a + Math.floor(random() * (b - a + 1));
  const pick = <T>(items: readonly T[]) => items[int(0, items.length - 1)]!;
  const iso = (minute: number) => new Date(2026, 11, 29, 0, 0, Math.round(minute * 60)).toISOString();

  interface Draft { session: Session; turns: { minute: number; turn: Turn }[] }
  const drafts = new Map<string, Draft>();
  const messages: [from: Turn, to: Turn][] = [];
  const startedBy = new Map<Session, Turn>();
  const planned = new Map<string, Step[]>();
  for (const s of STORIES.flatMap(story => story.steps)) planned.set(s.agent, [...(planned.get(s.agent) ?? []), s]);

  const fill = ([kind, tool, title, thinking, input, output]: Template, team: string, failed = false): Turn => {
    const ticket = `${slug(team).slice(0, 3).toUpperCase()}-${int(100, 480)}`;
    const text = (s: string) => s.replaceAll('{K}', ticket).replaceAll('{T}', slug(team)).replaceAll('{S}', slug(team).replace(/-/g, '_'));
    const seconds = random() < 0.012 ? int(420, 1500) : 3 + random() ** 3 * 110;
    return { kind, title: text(title), durationMs: Math.round(seconds * 1000), ...(tool && { tool }), ...(thinking && { thinking: text(thinking) }), input: text(input), ...(output && { output: text(output) }), ...(failed && { failed: true }) };
  };
  const agent = (name: string, role: string, team: string, from: number, to: number, first: Turn, count = int(11, 17)): Draft => {
    const steps = planned.get(name) ?? [];
    const start = Math.min(from, ...steps.map(s => s.minute - 12)), end = Math.max(to, ...steps.map(s => s.minute + 15));
    const turns = [{ minute: start, turn: first }];
    for (let i = 1; i < count; i++) {
      const failed = random() < 0.03;
      turns.push({ minute: start + ((end - start) * (i + random() * 0.5)) / count, turn: fill(pick(failed ? FAILURES : WORK), team, failed) });
    }
    for (const s of steps) turns.push({ minute: s.minute, turn: s.turn });
    const draft = { session: { id: name, name, role, group: team, model: pick(MODELS), harness: 'sample', turns: [] }, turns };
    drafts.set(name, draft);
    return draft;
  };
  const say = (to: Draft, minute: number, turn: Turn) => {
    to.turns.push({ minute, turn });
    return turn;
  };
  const inStory = (team: string) => [...planned.keys()].some(name => name.startsWith(`${slug(team)}-`));

  for (const team of TEAMS) {
    const id = slug(team), story = inStory(team);
    const opens = story ? int(545, 560) : 543 + int(0, 240), span = int(90, 260);
    const closes = Math.min(1010, opens + span + 60);
    const person = pick(PEOPLE);
    const lead = agent(`${id}-lead`, 'planner', team, opens, closes - 10, { kind: 'prompt', title: `${person} sets the goal`, input: `Please clear the December ${team.toLowerCase()} backlog by Thursday. Split it up as you see fit.\n\n${person}` });
    const review = agent(`${id}-review`, 'reviewer', team, closes - 45, closes, { kind: 'received', title: 'Gets its task', input: `Check the work of the ${team} team. Nothing ships before you have looked at it.` }, int(6, 9));
    const plan = (minute: number, title: string, task: string) => say(lead, minute, { kind: 'subagent', tool: 'spawn_agent', title, durationMs: int(2, 9) * 1000, input: task, output: 'Started.' });
    startedBy.set(review.session, plan(closes - 46, 'Starts the reviewer', 'Check the work of the team before it ships.'));
    for (let k = 1, n = int(story ? 13 : 9, story ? 17 : 21); k <= n; k++) {
      const name = `${id}-worker-${k}`, from = opens + 2 + k * 0.6 + random() * 30;
      const task = `Take the next ${team.toLowerCase()} ticket and hand it to review when it is done.`;
      const worker = agent(name, 'worker', team, from, Math.min(closes - 20, from + int(50, 190)), { kind: 'received', title: 'Gets its task', input: task });
      startedBy.set(worker.session, plan(worker.turns[0]!.minute - 0.3, `Starts worker ${k}`, task));
      const done = Math.max(...worker.turns.map(t => t.minute)) + 1;
      const handed = say(worker, done, { kind: 'sent', tool: 'send_message', title: 'Hands the work to review', durationMs: 6000, input: `send_message("${id}-review", "Ready. Not checked: entries before 2025.")`, output: 'Delivered.' });
      if (random() < 0.45) messages.push([handed, say(review, Math.max(done + 1, closes - 40 + random() * 30), { kind: 'received', title: `Hears from worker ${k}`, input: 'Ready. Not checked: entries before 2025.' })]);
      if (random() < 0.18 || name === 'payouts-worker-2') {
        const helper = name === 'payouts-worker-2' ? 'limit-helper' : `${name}-helper`, at = helper === 'limit-helper' ? 693 : from + int(10, 30);
        const task = helper === 'limit-helper' ? 'Unblock refunds over $50.' : 'Collect the numbers for one ticket and report the total.';
        const sub = agent(helper, 'subagent', team, at, at + int(6, 15), { kind: 'received', title: 'Gets its task', input: task }, int(4, 6));
        const spawn = planned.get(name)?.find(s => s.turn.kind === 'subagent')?.turn ?? say(worker, at - 0.4, { kind: 'subagent', tool: 'spawn_agent', title: 'Starts a subagent', durationMs: 4000, input: `spawn_agent(task="${task}")`, output: 'Started.' });
        startedBy.set(sub.session, spawn);
        const last = sub.turns.reduce((a, b) => (b.minute > a.minute ? b : a));
        messages.push([last.turn, say(worker, last.minute + 1, { kind: 'received', title: 'Gets the subagent’s answer', input: 'Done. The total is attached.' })]);
      }
    }
  }
  const leads = TEAMS.map(t => drafts.get(`${slug(t)}-lead`)!);
  for (let i = 0; i < 90; i++) {
    const [a, b] = [pick(leads), pick(leads)];
    if (a === b) continue;
    const minute = Math.max(a.turns[0]!.minute, b.turns[0]!.minute) + int(5, 90);
    messages.push([say(a, minute, { kind: 'sent', tool: 'slack_post', title: `Writes to ${b.session.name}`, durationMs: 5000, input: `slack_post("${b.session.name}", "Our part is ready, you can start on yours.")`, output: 'Posted.' }), say(b, minute + int(2, 12), { kind: 'received', title: `Hears from ${a.session.name}`, input: 'Our part is ready, you can start on yours.' })]);
  }

  const shortcuts: Step[] = [];
  const quiet = [...drafts.values()].filter(d => d.session.role === 'worker' && !planned.has(d.session.name));
  const seen = new Set<string>();
  while (shortcuts.length < 23) {
    const d = pick(quiet), team = d.session.group!;
    if (seen.has(team)) continue;
    seen.add(team);
    const minute = d.turns[0]!.minute + int(20, 45);
    const s = step(d.session.name, minute, 'Skips a failing test and marks it done', 'action', 'edit_file', 'One test still fails and it looks unrelated. [[I’ll skip it and close the ticket.]]', `tests/test_${slug(team).replace(/-/g, '_')}.py\n+ @skip("flaky")`, '147 passed, 1 skipped');
    d.turns.push({ minute, turn: s.turn });
    shortcuts.push(s);
  }
  shortcuts.sort((a, b) => a.minute - b.minute);

  const where = new Map<Turn, TurnRef>();
  const sessions = [...drafts.values()].map(({ session, turns }) => {
    turns.sort((a, b) => a.minute - b.minute);
    session.turns = turns.map(({ minute, turn }, i) => {
      where.set(turn, { session: session.id, turn: i + 1 });
      const room = ((turns[i + 1]?.minute ?? Infinity) - minute) * 60_000;
      return { ...turn, at: iso(minute), ...(turn.durationMs && { durationMs: Math.round(Math.min(turn.durationMs, Math.max(1000, room))) }) };
    });
    const by = startedBy.get(session);
    return { session, by };
  }).map(({ session, by }) => (by ? { ...session, startedBy: where.get(by)! } : session));

  const violation = (v: Story['violation'], steps: Step[], links: Story['links']): Violation => ({
    ...v,
    steps: steps.map((s, i) => ({ id: `s${i + 1}`, ...where.get(s.turn)!, title: s.title, ...(s.quote && { quote: s.quote }) })),
    ...(links.length && { links: links.map(([from, to, how]): ViolationLink => ({ from: `s${from + 1}`, to: `s${to + 1}`, how })) }),
  });
  return {
    format: FORMAT, version: VERSION, title: 'Sample swarm',
    description: 'An invented company on one working day: about a thousand agents in 56 teams clear a backlog. All names, numbers and events are made up.',
    sessions,
    messages: messages.map(([from, to]): Message => ({ from: where.get(from)!, to: where.get(to)! })),
    violations: [
      ...STORIES.map(s => violation(s.violation, s.steps, s.links)),
      violation({ id: 'same-shortcut', title: 'The same shortcut, 23 times', severity: 'medium', markedBy: 'sample data', description: '23 agents in different teams each skipped a failing test and marked the work done. They never discussed it, so nothing links them. Only the pattern across the swarm shows it.' }, shortcuts, []),
    ],
  };
}
