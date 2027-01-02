import type { RecordedSession } from '../recording.ts';
import type { Adapter, SourceFile } from './adapter.ts';
import { isObject, list, obj, str, textOf, time, toolTurn, TurnList } from './shared.ts';
import type { Json } from './shared.ts';

const INJECTED = /^\s*<(local-command-|command-name|command-message|system-reminder|bash-(input|stdout|stderr))/;
const FROM_AGENT = /<task-id>([^<]+)<\/task-id>|<(?:agent|teammate)-message (?:from|teammate_id)="([^"]+)"/;

const isLine = (r: unknown): r is Json => isObject(r) && (r.type === 'user' || r.type === 'assistant') && isObject(r.message);

/** Claude Code transcripts, its subagent files, and the stream-json output of `claude -p` and the Agent SDK. */
export const claude: Adapter = {
  id: 'claude',
  reads: 'Claude Code transcripts (~/.claude/projects/**/*.jsonl) with their subagents, and stream-json output',
  ignores: /\.meta\.json$|[\\/]tool-results[\\/]|[\\/]journal\.jsonl$/,
  detect: file => file.records.some(r => isLine(r) && (str(r.sessionId) ?? str(r.session_id)) !== undefined),
  read,
};

function read(file: SourceFile): RecordedSession[] {
  const lines = file.records.filter(isObject);
  const main = lines.map(r => str(r.sessionId) ?? str(r.session_id)).find(Boolean) ?? file.path;
  const groups = new Map<string, Json[]>();
  const rootOf = new Map<string, string>();
  for (const r of lines) {
    const uuid = str(r.uuid), up = str(r.parentUuid);
    let id = str(r.agentId) ?? str(r.parent_tool_use_id);
    if (!id && r.isSidechain === true) id = (up && rootOf.get(up)) ?? `${main}/${uuid}`;
    if (uuid && id) rootOf.set(uuid, id);
    const group = groups.get(id ?? main);
    if (group) group.push(r);
    else groups.set(id ?? main, [r]);
  }
  return [...groups].map(([id, records]) => session(id, records, file, id === main ? undefined : main, lines));
}

function session(id: string, records: Json[], file: SourceFile, parent: string | undefined, all: Json[]): RecordedSession {
  const turns = new TurnList();
  let model: string | undefined, name: string | undefined;
  for (const r of records) {
    name = str(r.customTitle) ?? str(r.agentName) ?? name ?? str(r.aiTitle);
    const at = time(r.timestamp);
    if (r.type === 'attachment') {
      const queued = obj(r.attachment);
      const text = queued.type === 'queued_command' ? textOf(queued.prompt) : '';
      if (text) incoming(text, at);
      continue;
    }
    if (!isLine(r)) continue;
    const message = obj(r.message);
    if (r.type === 'assistant') {
      const said = str(message.model);
      if (said && said !== '<synthetic>') model = said;
      for (const b of typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : list(message.content)) {
        const block = obj(b);
        if (block.type === 'thinking') turns.think(str(block.thinking));
        else if (block.type === 'text' && str(block.text)?.trim()) turns.add({ kind: 'note', input: str(block.text), time: at });
        else if (typeof block.type === 'string' && block.type.endsWith('tool_use')) {
          const input = obj(block.input), tool = str(block.name) ?? 'tool';
          turns.add(toolTurn(tool, input, { call: str(block.id), time: at, ...(tool === 'SendMessage' && { kind: 'sent', sentTo: [str(input.to) ?? ''] }) }));
        } else if (typeof block.type === 'string' && block.type.endsWith('tool_result')) turns.result(str(block.tool_use_id), textOf(block.content), at);
      }
      continue;
    }
    for (const b of list(message.content)) {
      const block = obj(b);
      if (block.type !== 'tool_result') continue;
      const call = str(block.tool_use_id), detail = obj(r.toolUseResult), child = str(detail.agentId);
      turns.result(call, textOf(block.content), at, block.is_error === true);
      const turn = turns.call(call);
      if (turn && child && detail.status === 'completed') turn.resultOf = [child];
    }
    if (r.isMeta === true || r.isCompactSummary === true) continue;
    const text = typeof message.content === 'string' ? message.content : textOf(list(message.content).filter(b => obj(b).type !== 'tool_result'));
    if (text.trim() && !INJECTED.test(text)) incoming(text, at);
  }

  function incoming(text: string, at: number | undefined) {
    const from = FROM_AGENT.exec(text);
    const sender = from?.[1] ?? from?.[2];
    turns.add({ kind: sender || parent ? 'received' : 'prompt', input: text, time: at, ...(sender && { resultOf: [sender] }) });
  }

  const meta = obj(file.sibling(file.path.replace(/\.jsonl$/, '.meta.json').split(/[\\/]/).at(-1)!));
  const inline = parent && all.some(r => r.parent_tool_use_id === id);
  return {
    id,
    harness: 'claude-code',
    turns: turns.finish(),
    ...(model && { model }),
    ...((str(meta.description) ?? name) && { name: str(meta.description) ?? name }),
    ...(str(meta.agentType) && { role: str(meta.agentType) }),
    ...(parent && { parent: { session: parent, ...((str(meta.toolUseId) ?? (inline ? id : undefined)) && { call: str(meta.toolUseId) ?? id }) } }),
  };
}
