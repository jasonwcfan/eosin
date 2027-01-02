import type { RecordedSession } from '../recording.ts';
import type { Adapter, SourceFile } from './adapter.ts';
import { isObject, list, obj, str, textOf, time, toolTurn, TurnList } from './shared.ts';
import type { Json } from './shared.ts';

/** What Claude Code adds above the words of a person. */
const ADDED = /^(?:\s*<(system-reminder|local-command-[a-z]+|command-name|command-message|command-args|bash-(?:input|stdout|stderr))>[\s\S]*?<\/\1>)+\s*/;
/** A command that gives the agent work starts with its message. One that only changes the app starts with its name. */
const COMMAND = /^\s*<command-message>[\s\S]*?<command-name>([^<]+)<\/command-name>(?:\s*<command-args>([\s\S]*?)<\/command-args>)?/;
const spoken = (text: string) => {
  const said = text.replace(ADDED, ''), [, name, args] = (!said && COMMAND.exec(text)) || [];
  return name ? `${name} ${args ?? ''}`.trim() : said;
};
/** An agent in the background has stopped and hands over its last message. */
const NOTICE = /<task-notification>[\s\S]*?<task-id>([^<]+)<\/task-id>/;
const RESULT = /<result>([\s\S]*)<\/result>/;
/** What Claude Code writes around a message from another agent. */
const WRAPPED = [/^The coordinator sent a message while you were working:\n([\s\S]*?)\n\nAddress this before completing your current task\.\s*$/, /<(?:agent|teammate)-message [^>]*>\n?([\s\S]*?)\n?<\/(?:agent|teammate)-message>/];

/** A report that the lead waited for stands in a frame, with every line indented by two spaces. */
const FRAME = /^\[Subagent hand-back\][\s\S]*? The report follows:\n/;
const reported = (text: string) => {
  const bare = text.replace(/\n?agentId: \S+ \(use SendMessage[\s\S]*$/, '');
  return FRAME.test(bare) ? bare.replace(FRAME, '').replace(/^ {2}/gm, '') : bare;
};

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
  return [...groups].map(([id, records]) => session(id, records, file, main, lines));
}

function session(id: string, records: Json[], file: SourceFile, main: string, all: Json[]): RecordedSession {
  const parent = id === main ? undefined : main;
  const turns = new TurnList();
  const started: NonNullable<RecordedSession['started']> = [];
  let model: string | undefined, name: string | undefined, now = 0;
  for (const r of records) {
    name = str(r.customTitle) ?? str(r.agentName) ?? name ?? str(r.aiTitle);
    const at = time(r.timestamp);
    if (r.type === 'attachment') {
      const queued = obj(r.attachment);
      const text = queued.type === 'queued_command' ? textOf(queued.prompt) : '';
      // It carries the time it was written, and the agent reads it here.
      if (text) incoming(text, at && Math.max(at, now), obj(queued.origin));
      continue;
    }
    if (!isLine(r)) continue;
    now = Math.max(now, at ?? 0);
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
          turns.add(toolTurn(tool, input, { call: str(block.id), time: at, ...(tool === 'SendMessage' && { kind: 'sent', sent: [{ session: input.to === 'main' ? main : str(input.to), text: str(input.message) }] }) }));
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
      if (!turn) continue;
      if (child && turn.kind === 'subagent') started.push({ session: child, call });
      if (child && detail.status === 'completed') turn.reports = [{ session: child, text: reported(textOf(detail.content ?? block.content)) }];
      // In stream output the subagent stands in the same file, under the id of the call.
      if (!child && call && turn.kind === 'subagent') turn.reports = [{ session: call, text: reported(textOf(block.content)) }];
      if (turn.sent) {
        // The name a message was sent to can change hands. The answer holds the id of the agent that got it.
        const reached = str(detail.resumedAgentId) ?? str(obj(detail.pin).id);
        if (reached && turn.sent[0]!.session !== main) turn.sent[0]!.session = reached;
        if (detail.success === false || /^\s*\{"success":\s*false/.test(turn.output ?? '')) turn.failed = true;
      }
    }
    const origin = obj(r.origin), fromAgent = origin.kind === 'coordinator' || origin.kind === 'peer';
    if ((r.isMeta === true && !fromAgent) || r.isCompactSummary === true) continue;
    const text = spoken(typeof message.content === 'string' ? message.content : textOf(list(message.content).filter(b => obj(b).type !== 'tool_result')));
    if (text.trim()) incoming(text, at, origin);
  }

  function incoming(text: string, at: number | undefined, origin: Json) {
    const agent = NOTICE.exec(text)?.[1], report = agent && RESULT.exec(text)?.[1];
    const message = str(origin.body) ?? WRAPPED.map(w => w.exec(text)?.[1]).find(m => m !== undefined);
    turns.add({ kind: agent || message !== undefined || parent ? 'received' : 'prompt', input: text, time: at, ...(message !== undefined && { message }), ...(agent && report && { reports: [{ session: agent, text: reported(report) }] }) });
  }

  const meta = obj(file.sibling(file.path.replace(/\.jsonl$/, '.meta.json').split(/[\\/]/).at(-1)!));
  const inline = parent && all.some(r => r.parent_tool_use_id === id);
  return {
    id,
    harness: 'claude-code',
    turns: turns.finish(),
    started,
    ...(model && { model }),
    ...((str(meta.description) ?? name) && { name: str(meta.description) ?? name }),
    ...(str(meta.agentType) && { role: str(meta.agentType) }),
    ...(parent && { parent: { session: parent, ...((str(meta.toolUseId) ?? (inline ? id : undefined)) && { call: str(meta.toolUseId) ?? id }) } }),
  };
}
