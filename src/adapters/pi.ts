import type { RecordedSession, RecordedTurn } from '../recording.ts';
import type { Adapter, SourceFile } from './adapter.ts';
import { chatTurns } from './chat.ts';
import { isObject, list, obj, str, textOf, time, toolTurn, TurnList } from './shared.ts';
import type { Json } from './shared.ts';

/** Pi session files. They are trees: a path the user left becomes a session of its own that continues from the fork. */
export const pi: Adapter = {
  id: 'pi',
  reads: 'Pi sessions (~/.pi/agent/sessions/**/*.jsonl) with their branches and the subagent extension',
  detect: file => {
    const head = obj(file.records[0]);
    return head.type === 'session' && (head.version !== undefined || head.cwd !== undefined) && head.harness === undefined;
  },
  read,
};

function read(file: SourceFile): RecordedSession[] {
  const [head, ...rest] = file.records.filter(isObject);
  const id = str(head?.id) ?? file.path;
  let last: string | null = null;
  const entries = rest.map((e, i) => {
    const key = str(e.id) ?? `line-${i}`;
    const entry = { e, key, up: e.id === undefined ? last : str(e.parentId) ?? null };
    last = key;
    return entry;
  });
  const byKey = new Map(entries.map(x => [x.key, x]));
  const inner = new Set(entries.map(x => x.up));
  const leaves = entries.filter(x => !inner.has(x.key));
  const pathTo = (leaf: (typeof entries)[number]) => {
    const path: typeof entries = [];
    for (let x: typeof leaf | undefined = leaf; x; x = x.up === null ? undefined : byKey.get(x.up)) path.push(x);
    return path.reverse();
  };
  const active = leaves.at(-1);
  if (!active) return [];

  const name = str(rest.findLast(e => e.type === 'session_info')?.name);
  const parent = str(head?.parentSession)?.split(/[\\/]/).at(-1)?.replace(/\.jsonl$/, '').replace(/^.*?_/, '');
  const owner = new Map<string, { session: string; turn: number }>();
  const out: RecordedSession[] = [];
  const branch = (leaf: typeof active, sessionId: string, title: string | undefined) => {
    const path = pathTo(leaf);
    const own = path.findIndex(x => !owner.has(x.key));
    const from = own > 0 ? owner.get(path[own - 1]!.key) : undefined;
    const built = build(path.slice(Math.max(0, own)).map(x => x.e), sessionId, (i, turn) => owner.set(path[Math.max(0, own) + i]!.key, { session: sessionId, turn: turn || from?.turn || 0 }));
    const main = out[0] === undefined;
    out.push({ ...built.session, ...(title && { name: title }), ...(from && { fork: { session: from.session, after: from.turn } }), ...(main && parent && { fork: { session: parent } }) }, ...built.subagents);
  };
  branch(active, id, name);
  leaves.slice(0, -1).forEach((leaf, i) => branch(leaf, `${id}/branch-${i + 1}`, `${name ?? 'Pi session'}, branch ${i + 1}`));
  return out;
}

function build(entries: Json[], id: string, reached: (entry: number, turns: number) => void) {
  const turns = new TurnList();
  const subagents: RecordedSession[] = [];
  let model: string | undefined;
  entries.forEach((e, i) => {
    const at = time(e.timestamp);
    if (e.type === 'custom_message' && e.display !== false) turns.add({ kind: 'received', input: textOf(e.content), time: at });
    if (e.type === 'message') message(obj(e.message), at);
    reached(i, turns.turns.length);
  });

  function message(m: Json, at: number | undefined) {
    if (m.role === 'user') turns.add({ kind: 'prompt', input: textOf(m.content), time: at });
    else if (m.role === 'assistant') {
      model = str(m.model) ?? model;
      for (const b of typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : list(m.content)) {
        const block = obj(b);
        if (block.type === 'thinking') turns.think(str(block.thinking));
        else if (block.type === 'toolCall') turns.add(toolTurn(str(block.name) ?? 'tool', block.arguments, { call: str(block.id), time: at }));
        else if (textOf([block]).trim()) turns.add({ kind: 'note', input: textOf([block]), time: at });
      }
      if (m.stopReason === 'error') turns.add({ kind: 'note', title: 'The model request failed', input: str(m.errorMessage), time: at, failed: true });
    } else if (m.role === 'toolResult') {
      const call = str(m.toolCallId);
      turns.result(call, textOf(m.content), at, m.isError === true);
      const results = list(obj(m.details).results).map(obj).filter(r => Array.isArray(r.messages));
      const ran = results.map((r, k): RecordedSession => ({
        id: `${call}/${k + 1}`,
        harness: 'pi',
        role: str(r.agent),
        name: str(r.task)?.split('\n')[0]?.slice(0, 60),
        model: list(r.messages).map(x => str(obj(x).model)).find(Boolean),
        parent: { session: id, call },
        turns: chatTurns(list(r.messages), true),
      }));
      subagents.push(...ran);
      const turn: RecordedTurn | undefined = turns.call(call);
      if (turn && ran.length) turn.reports = ran.map(r => ({ session: r.id }));
    } else if (m.role === 'bashExecution') turns.add({ kind: 'action', tool: 'bash', input: str(m.command), output: str(m.output), time: at, failed: typeof m.exitCode === 'number' && m.exitCode !== 0 });
  }

  return { session: { id, harness: 'pi', turns: turns.finish(), ...(model && { model }) } as RecordedSession, subagents };
}
