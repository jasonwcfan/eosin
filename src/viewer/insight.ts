import type { AgentNode, Scene, TurnNode } from './scene.ts';

export interface Insight {
  /** Turns whose tool reported an error, in order of time. */
  failed: TurnNode[];
  /** Failures per tool, most first. */
  tools: [tool: string, count: number][];
  slowest: TurnNode[];
  /** Messages by how long they lay unread, in seconds. */
  waits: { from: TurnNode; to: TurnNode; seconds: number }[];
}

const MOST = 12;

/** What the trace itself says about failures and lost time. None of this judges what an agent did. */
export function insightOf(scene: Scene): Insight {
  const failed = scene.turns.filter(t => t.turn.failed).sort((a, b) => a.time - b.time);
  const tools = new Map<string, number>();
  for (const t of failed) tools.set(t.turn.tool ?? t.turn.kind, (tools.get(t.turn.tool ?? t.turn.kind) ?? 0) + 1);
  return {
    failed,
    tools: [...tools].sort((a, b) => b[1] - a[1]),
    // A turn that waits for a subagent is long because the subagent's own turns are.
    slowest: scene.turns.filter(t => t.seconds >= 1 && t.turn.kind !== 'subagent').sort((a, b) => b.seconds - a.seconds).slice(0, MOST),
    waits: !scene.timed ? [] : scene.messages
      .map(m => ({ ...m, seconds: (m.to.time - m.from.time) / 1000 - m.from.seconds }))
      .filter(m => m.seconds >= 1)
      .sort((a, b) => b.seconds - a.seconds)
      .slice(0, MOST),
  };
}

export interface Found {
  words: string;
  agents: AgentNode[];
  turns: TurnNode[];
}

export function search(scene: Scene, words: string): Found {
  const needle = words.toLowerCase();
  const agents = scene.agents.filter(a => [a.name, a.id, a.group.name].some(s => s?.toLowerCase().includes(needle)));
  const turns = scene.turns.filter(({ turn }) => [turn.title, turn.tool, turn.thinking, turn.input, turn.output].some(s => s?.toLowerCase().includes(needle)));
  return { words, agents, turns };
}

/** Turns begun in each of `n` equal parts of the run, as a share of the busiest. */
export function busyness(scene: Scene, n = 160): number[] {
  const parts = Array<number>(n).fill(0), size = (scene.ended - scene.began) / n;
  for (const t of scene.turns) parts[Math.min(n - 1, Math.floor((t.time - scene.began) / size))]!++;
  const most = Math.max(...parts, 1);
  return parts.map(v => v / most);
}
