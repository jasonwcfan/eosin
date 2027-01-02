import type { RecordedSession, RecordedTurn, Report } from '../recording.ts';
import type { TurnKind } from '../trace.ts';
import type { Adapter, SourceFile } from './adapter.ts';
import { chatTurns } from './chat.ts';
import { isObject, list, obj, parseJson, str, textOf, time, toolTurn, TurnList } from './shared.ts';
import type { Json } from './shared.ts';

/** Pi session files. They are trees: a path the user left becomes a session of its own that continues from the fork. */
export const pi: Adapter = {
  id: 'pi',
  reads: 'Pi sessions (~/.pi/agent/sessions/**/*.jsonl) with their branches, and the extensions pi-subagents and pi-intercom',
  ignores: /[\\/]subagent-artifacts[\\/]/,
  detect: file => {
    const head = obj(file.records[0]);
    return head.type === 'session' && (head.version !== undefined || head.cwd !== undefined) && head.harness === undefined;
  },
  read,
};

/** pi-subagents keeps each agent in `<session that started it>/<run>/run-<n>/session.jsonl`, and names agents by their run. */
const RUN = /([^\\/]+)[\\/]run-(\d+)[\\/]session\.jsonl$/;
const runOf = (path: string | undefined) => {
  const [, run, n] = RUN.exec(path ?? '') ?? [];
  return run && agentOf(run, Number(n));
};
const agentOf = (run: string, index: unknown) => (index ? `${run}/${index}` : run);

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

  const name = str(rest.findLast(e => e.type === 'session_info' && !/: You are reviving a previous/.test(str(e.name) ?? ''))?.name);
  const alias = runOf(file.path);
  const parent = runOf(str(head?.parentSession)) ?? str(head?.parentSession)?.split(/[\\/]/).at(-1)?.replace(/\.jsonl$/, '').replace(/^.*?_/, '');
  const owner = new Map<string, { session: string; turn: number }>();
  const out: RecordedSession[] = [];
  const branch = (leaf: typeof active, sessionId: string, title: string | undefined) => {
    const path = pathTo(leaf);
    const own = path.findIndex(x => !owner.has(x.key));
    const from = own > 0 ? owner.get(path[own - 1]!.key) : undefined;
    const built = build(path.slice(Math.max(0, own)).map(x => x.e), sessionId, (i, turn) => owner.set(path[Math.max(0, own) + i]!.key, { session: sessionId, turn: turn || from?.turn || 0 }));
    const main = out[0] === undefined;
    if (main && alias) agent(built.session);
    out.push({ ...built.session, ...(title && { name: title }), ...(from && { fork: { session: from.session, after: from.turn } }), ...(main && parent && { fork: { session: parent } }), ...(main && alias && { alias, ...(parent && { parent: { session: parent } }) }) }, ...built.subagents);
  };
  branch(active, id, name);
  leaves.slice(0, -1).forEach((leaf, i) => branch(leaf, `${id}/branch-${i + 1}`, `${name ?? 'Pi session'}, branch ${i + 1}`));
  return out;
}

const FRAMED = /^(?:Task: ([\s\S]*)|Mid-run steering from the parent orchestrator:\n\n([\s\S]*)\n\nIncorporate this guidance at the next safe point\.[^\n]*)$/;
const REVIVED = /^You are reviving a previous subagent conversation\.\n[\s\S]*?\n\nFollow-up:\n([\s\S]*)$/;
const OWN_REPORT = /\s*```acceptance-report\n[\s\S]*?\n```\s*$/;

/** What an agent of pi-subagents reads comes from the one that started it, in a frame. Its last words get a form for the program, which nobody else reads. */
function agent(session: RecordedSession) {
  for (const turn of session.turns) {
    if (turn.kind === 'prompt') {
      const [, task, steered] = FRAMED.exec(turn.input ?? '') ?? [];
      turn.kind = 'received';
      if (task ?? steered) turn.message = REVIVED.exec(task ?? '')?.[1] ?? task ?? steered;
    } else if (turn.kind === 'note' && OWN_REPORT.test(turn.input ?? '')) turn.message = turn.input!.replace(OWN_REPORT, '');
  }
}

/** The results in the notice that a run has finished: the text of one agent, or a list by a key that each agent also gets. */
function finished(run: Json, text: string): Report[] {
  const alone = runOf(str(run.sessionValue)), said = /^Background task completed: \*\*(.+?)\*\*\n\n\1:\n([\s\S]*)\n\nRetention-managed async directory: /.exec(text)?.[2];
  if (alone && said && run.status === 'completed') return [{ session: alone, text: said.replace(OWN_REPORT, '') }];
  const results = new Map(list(obj(parseJson(/ Return: (\{[\s\S]*?\n\})(?= Trace:|\n|$)/.exec(text)?.[1] ?? '')).children).map(c => [str(obj(c).key), str(obj(c).output)]));
  return list(run.childRuns).map(obj).flatMap(c => (str(c.runId) && c.status === 'completed' ? [{ session: str(c.runId), text: results.get(str(c.workflowKey)) ?? '' }] : []));
}

/** In a chain each agent gets the last words of the one before it, and only the last one answers the agent that started them. */
function handedOver(ran: RecordedSession[], call: RecordedTurn, chain: boolean): Report[] {
  return ran.flatMap((r, k): Report[] => {
    const last = r.turns.at(-1)!, said = last.kind === 'note' ? last.input?.trim() : undefined, next = chain ? ran[k + 1]?.turns[0] : undefined;
    if (said && call.output?.includes(said)) return [{ session: r.id }];
    if (!said || !next?.input?.includes(said)) return [];
    next.arrived = `${r.id}/result`;
    last.sent = [{ id: next.arrived }];
    return [];
  });
}

/** The supervisor's answer carries the id of the question, so it needs one of its own. */
const answerTo = (question: unknown) => `answer to ${str(question)}`;

/** What a call of the two extensions does, which its name does not always say. */
function kindIn(tool: string | undefined, args: Json, known: TurnKind): TurnKind {
  if (tool === 'intercom') return /^(send|ask|reply)$/.test(str(args.action) ?? '') ? 'sent' : 'lookup';
  if (/^(contact_supervisor|subagent_steer|subagent_reply)$/.test(tool ?? '')) return 'sent';
  return /^subagent_/.test(tool ?? '') ? 'subagent' : known;
}

function build(entries: Json[], id: string, reached: (entry: number, turns: number) => void) {
  const turns = new TurnList();
  const subagents: RecordedSession[] = [];
  const started: NonNullable<RecordedSession['started']> = [];
  /** The message in the arguments of a call. */
  const sentText = new Map<RecordedTurn, string>();
  /** The calls that began a run, by its id. */
  const runs = new Map<string, string | undefined>();
  let model: string | undefined;
  entries.forEach((e, i) => {
    const at = time(e.timestamp);
    // A finished run is hidden from the person, but the model reads it.
    if (e.type === 'custom_message' && (e.display !== false || e.customType === 'subagent-notify')) notice(e, turns.add({ kind: 'received', input: textOf(e.content), time: at }));
    if (e.type === 'custom') noted(str(e.customType), obj(e.data));
    if (e.type === 'message') message(obj(e.message), at);
    reached(i, turns.turns.length);
  });

  /** Both extensions give a message the same id where it is sent and where it arrives. */
  function notice(e: Json, turn: RecordedTurn) {
    const d = obj(e.details);
    if (e.customType === 'intercom_message') Object.assign(turn, { arrived: str(obj(d.message).id), message: str(d.bodyText) });
    if (e.customType === 'subagent_supervisor_request') Object.assign(turn, { arrived: str(d.requestId), message: str(d.requestBody) });
    if (e.customType !== 'subagent-notify') return;
    for (const run of list(d.runs).map(obj)) {
      for (const c of list(run.childRuns).map(obj)) if (str(c.runId)) started.push({ session: str(c.runId)!, call: runs.get(str(run.runId) ?? ''), role: str(c.agent) });
      turn.reports = [...(turn.reports ?? []), ...finished(run, turn.input ?? '')];
    }
  }

  /** `intercom` with the action "ask" waits for the answer, and notes its id before the result. */
  function noted(type: string | undefined, d: Json) {
    if (type !== 'intercom_sent' && type !== 'intercom_received') return;
    const open = turns.turns.filter(t => t.tool === 'intercom' && t.output === undefined);
    if (type === 'intercom_received') {
      const asked = open.filter(t => t.sent);
      if (asked.length === 1) asked[0]!.arrived = str(d.messageId);
      return;
    }
    const text = str(obj(d.message).text);
    const from = open.find(t => !t.sent && sentText.get(t) === text);
    if (from) from.sent = [{ id: str(d.messageId), text }];
  }

  function answered(tool: string, d: Json, turn: RecordedTurn) {
    if (tool === 'intercom' && d.delivered === true) turn.sent = [{ id: str(d.messageId) }];
    if (tool === 'contact_supervisor' && str(d.requestId)) {
      turn.sent = [{ id: str(d.requestId) }];
      if (/^\*\*Reply from supervisor:\*\*/.test(turn.output ?? '')) turn.arrived = answerTo(d.requestId);
    }
    if (tool === 'subagent_steer') {
      const s = obj(d.steering), text = sentText.get(turn);
      const targets = list(s.targets).map(obj).filter(x => x.state !== 'failed');
      if (str(s.sourceRunId)) turn.sent = targets.map(x => ({ session: agentOf(str(s.sourceRunId)!, x.index), text }));
    }
    // A revived agent goes on in the file of its earlier run.
    const revived = tool === 'subagent_resume' ? runOf(/^Session: (.+)$/m.exec(turn.output ?? '')?.[1]) : undefined;
    if (revived && sentText.has(turn)) turn.sent = [{ session: revived, text: sentText.get(turn) }];
    if (/^subagent(_workflow|_resume)?$/.test(tool) && str(d.runId) && !revived) {
      runs.set(str(d.runId)!, turn.call);
      started.push({ session: str(d.runId)!, call: turn.call });
    }
  }

  function message(m: Json, at: number | undefined) {
    if (m.role === 'user') turns.add({ kind: 'prompt', input: textOf(m.content), time: at });
    else if (m.role === 'assistant') {
      model = str(m.model) ?? model;
      for (const b of typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : list(m.content)) {
        const block = obj(b);
        if (block.type === 'thinking') turns.think(str(block.thinking));
        else if (block.type === 'toolCall') {
          const turn = turns.add(toolTurn(str(block.name) ?? 'tool', block.arguments, { call: str(block.id), time: at })), args = obj(block.arguments);
          turn.kind = kindIn(turn.tool, args, turn.kind);
          if (str(args.message)) sentText.set(turn, str(args.message)!);
          if (turn.tool === 'subagent_reply') turn.sent = [{ id: answerTo(args.replyTo) }];
        } else if (textOf([block]).trim()) turns.add({ kind: 'note', input: textOf([block]), time: at });
      }
      if (m.stopReason === 'error') turns.add({ kind: 'note', title: 'The model request failed', input: str(m.errorMessage), time: at, failed: true });
    } else if (m.role === 'toolResult') {
      const call = str(m.toolCallId);
      turns.result(call, textOf(m.content), at, m.isError === true);
      // The example extension keeps the whole run in the result, pi-subagents points to a file of its own.
      const results = list(obj(m.details).results).map(obj), filed = results.filter(r => runOf(str(r.sessionFile)));
      const ran = results.filter(r => Array.isArray(r.messages) && !filed.includes(r)).map((r, k): RecordedSession => ({
        id: `${id}/${call}/${k + 1}`,
        harness: 'pi',
        role: str(r.agent),
        name: str(r.task)?.split('\n')[0]?.slice(0, 60),
        model: list(r.messages).map(x => str(obj(x).model)).find(Boolean),
        parent: { session: id, call },
        turns: chatTurns(list(r.messages), true),
      }));
      subagents.push(...ran);
      const turn: RecordedTurn | undefined = turns.call(call);
      if (turn) answered(str(m.toolName) ?? '', obj(m.details), turn);
      if (turn && ran.length) turn.reports = handedOver(ran, turn, obj(m.details).mode === 'chain');
      if (turn && filed.length) {
        started.push(...filed.map(r => ({ session: runOf(str(r.sessionFile))!, call, role: str(r.agent) })));
        turn.reports = filed.map(r => ({ session: runOf(str(r.sessionFile)), text: str(r.finalOutput)?.replace(OWN_REPORT, '') ?? '' }));
      }
    } else if (m.role === 'bashExecution') turns.add({ kind: 'action', tool: 'bash', input: str(m.command), output: str(m.output), time: at, failed: typeof m.exitCode === 'number' && m.exitCode !== 0 });
  }

  return { session: { id, harness: 'pi', turns: turns.finish(), started, ...(model && { model }) } as RecordedSession, subagents };
}
