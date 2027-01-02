import type { SwarmTrace, Turn, TurnRef, Violation, ViolationStep } from '../trace.ts';

export interface Point {
  x: number;
  y: number;
}

/** One turn as the map sees it. `x`, `foot`, `barW` and `barH` change with the zoom, `gridX` and `gridY` never do. */
export interface TurnNode extends Point {
  agent: AgentNode;
  /** Counts from 0. */
  index: number;
  turn: Turn;
  /** Epoch milliseconds, filled in when the trace has no times. */
  time: number;
  seconds: number;
  /** 0 to 1, how tall its bar is. */
  tall: number;
  steps: Step[];
  reads: TurnNode[];
  readBy: TurnNode[];
  starts: AgentNode[];
  foot: number;
  barW: number;
  barH: number;
  gridX: number;
  gridY: number;
}

export interface AgentNode extends Point {
  id: string;
  name: string;
  /** The name without the part its group already says. */
  short: string;
  role: string;
  model: string;
  group: GroupNode;
  turns: TurnNode[];
  /** The agent that started this one, or that this one went on from. */
  parent?: AgentNode;
  /** The turn in which that happened. Left out when the recording only names the agent. */
  from?: TurnNode;
  /** True when a conversation split or went on, false when `parent` started this agent. */
  forked: boolean;
  began: number;
  ended: number;
  steps: Step[];
  seed: number;
  /** Size in world units right now. */
  w: number;
  h: number;
  head: number;
  /** Size as a row of bars. */
  farW: number;
  farH: number;
  /** Size as a grid of turns. */
  gridW: number;
  gridH: number;
  cols: number;
  /** Where its turns lie in `scene.turns`. */
  task?: { key: string; lines: string[] };
}

export interface GroupNode extends Point {
  name: string;
  agents: AgentNode[];
  w: number;
  h: number;
}

export interface Step {
  story: Story;
  data: ViolationStep;
  node: TurnNode;
  /** Its place in the story, counted from 1 in order of time. */
  number: number;
  from: Link[];
  to: Link[];
}

export interface Link {
  from: Step;
  to: Step;
  how?: string;
}

export interface Story {
  violation: Violation;
  steps: Step[];
  links: Link[];
}

export interface Scene {
  title: string;
  description: string;
  agents: AgentNode[];
  groups: GroupNode[];
  turns: TurnNode[];
  /** `time` is when it was read, or sent when the reader had been waiting for it. */
  messages: { from: TurnNode; to: TurnNode; time: number }[];
  stories: Story[];
  began: number;
  ended: number;
  /** False when no turn in the trace has a time, so none is shown. */
  timed: boolean;
}

const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/** Above this many agents, those without a group are grouped by the agent that started their branch. */
const UNGROUPED = 40;
/** In a quick run a bar of full height still stands for at least this long. */
const LEAST_FULL_SECONDS = 15;

export function buildScene(trace: SwarmTrace): Scene {
  const groups = new Map<string, GroupNode>();
  const byId = new Map<string, AgentNode>();
  const parents = new Map(trace.sessions.map(s => [s.id, (s.startedBy ?? s.continues)?.session]));
  const names = new Map(trace.sessions.map(s => [s.id, s.name]));
  const rootOf = (id: string) => {
    const seen = new Set<string>();
    for (let up = parents.get(id); up && !seen.has(up); up = parents.get(up)) {
      seen.add(up);
      id = up;
    }
    return id;
  };
  const timed = trace.sessions.some(s => s.turns.some(t => t.at));
  const firstTime = Math.min(...trace.sessions.flatMap(s => s.turns.flatMap(t => (t.at ? [Date.parse(t.at)] : []))).slice(0, 50_000));
  const base = timed ? firstTime : 0;
  const many = trace.sessions.length > UNGROUPED;

  const agents = trace.sessions.map((s): AgentNode => {
    const key = s.group ?? (many ? names.get(rootOf(s.id))! : '');
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { name: key, agents: [], x: 0, y: 0, w: 0, h: 0 }));
    const prefix = slug(key) + '-';
    const agent: AgentNode = {
      id: s.id, name: s.name, role: s.role ?? '', model: s.model ?? '', group,
      short: key && slug(s.name).startsWith(prefix) ? s.name.slice(prefix.length) : s.name,
      turns: [], forked: false, began: 0, ended: 0, steps: [], seed: hash(s.id),
      x: 0, y: 0, w: 0, h: 0, head: 0, farW: 0, farH: 0, gridW: 0, gridH: 0,
      cols: Math.max(5, Math.min(22, Math.ceil(Math.sqrt(s.turns.length * 1.9)))),
    };
    let last = base;
    agent.turns = s.turns.map((turn, index) => {
      const time = turn.at ? Date.parse(turn.at) : last + 1000;
      last = time;
      return { agent, index, turn, time, seconds: (turn.durationMs ?? 0) / 1000, tall: 0, steps: [], reads: [], readBy: [], starts: [], x: 0, y: 0, foot: 0, barW: 0, barH: 0, gridX: 0, gridY: 0 };
    });
    group.agents.push(agent);
    byId.set(s.id, agent);
    return agent;
  });

  const nodeAt = (ref: TurnRef) => byId.get(ref.session)!.turns[ref.turn - 1]!;
  trace.sessions.forEach((s, i) => {
    const from = s.startedBy ?? s.continues;
    if (!from) return;
    const agent = agents[i]!;
    agent.parent = byId.get(from.session)!;
    agent.forked = !s.startedBy;
    if (from.turn === undefined) return;
    agent.from = nodeAt({ session: from.session, turn: from.turn });
    agent.from.starts.push(agent);
  });
  if (!timed) orderWithoutTimes(agents);
  for (const a of agents) {
    a.began = a.turns[0]!.time;
    const last = a.turns.at(-1)!;
    a.ended = last.time + last.seconds * 1000;
  }

  const turns = agents.flatMap(a => a.turns);
  const lengths = turns.map(t => t.seconds).sort((a, b) => a - b);
  const full = Math.max(LEAST_FULL_SECONDS, lengths[Math.floor(lengths.length * 0.99)] ?? 0);
  for (const t of turns) t.tall = timed ? Math.max(0.1, Math.min(1, Math.sqrt(t.seconds / full))) : 0.45;

  const messages = trace.messages.map(m => {
    const from = nodeAt(m.from), to = nodeAt(m.to);
    return { from, to, time: Math.max(from.time, to.time) };
  });
  for (const m of messages) {
    m.from.readBy.push(m.to);
    m.to.reads.push(m.from);
  }

  const stories = trace.violations.map((violation): Story => {
    const story: Story = { violation, steps: [], links: [] };
    story.steps = violation.steps
      .map((data): Step => ({ story, data, node: nodeAt(data), number: 0, from: [], to: [] }))
      .sort((a, b) => a.node.time - b.node.time);
    story.steps.forEach((step, i) => {
      step.number = i + 1;
      step.node.steps.push(step);
      step.node.agent.steps.push(step);
    });
    const byStep = new Map(story.steps.map(s => [s.data.id, s]));
    story.links = (violation.links ?? []).map(l => ({ from: byStep.get(l.from)!, to: byStep.get(l.to)!, ...(l.how && { how: l.how }) }));
    for (const link of story.links) {
      link.from.to.push(link);
      link.to.from.push(link);
    }
    return story;
  });

  return {
    title: trace.title, description: trace.description ?? '', agents, groups: [...groups.values()], turns, messages, stories, timed,
    began: agents.reduce((m, a) => Math.min(m, a.began), Infinity),
    ended: agents.reduce((m, a) => Math.max(m, a.ended), -Infinity) + 1000,
  };
}

/** Without times a started agent at least comes after the turn that started it. */
function orderWithoutTimes(agents: AgentNode[]) {
  const placed = new Set<AgentNode>();
  const place = (a: AgentNode) => {
    if (placed.has(a)) return;
    placed.add(a);
    if (a.parent) place(a.parent);
    const start = a.parent ? (a.from ?? a.parent.turns[0]!).time + 500 : 0;
    a.turns.forEach((t, i) => (t.time = start + i * 1000));
  };
  agents.forEach(place);
}
