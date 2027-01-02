import type { RecordedSession, RecordedTurn, Report } from '../recording.ts';
import type { Adapter } from './adapter.ts';
import { chatTurns } from './chat.ts';
import { firstLine } from '../recording.ts';
import { isObject, list, obj, parseJson, str } from './shared.ts';
import type { Json } from './shared.ts';

const isSession = (r: unknown): r is Json => isObject(r) && typeof r.id === 'string' && typeof r.source === 'string' && r.started_at !== undefined && Array.isArray(r.messages);
const isTrajectory = (r: unknown): r is Json => isObject(r) && Array.isArray(r.conversations) && list(r.conversations).some(m => typeof obj(m).from === 'string') && (r.completed !== undefined || r.prompt_index !== undefined);

/** Hermes Agent: its session database, `hermes sessions export`, and saved trajectories. */
export const hermes: Adapter = {
  id: 'hermes',
  reads: 'Hermes Agent sessions (~/.hermes/state.db or `hermes sessions export`) with their subagents, and trajectory files',
  // Skills come with example conversations.
  ignores: /[\\/]\.hermes[\\/](.*[\\/])?skills[\\/]/,
  detect: file => file.records.some(r => isSession(r) || isTrajectory(r)),
  read: file => file.records.flatMap((r, i) => (isSession(r) ? [session(r)] : isTrajectory(r) ? [trajectory(r, file.path, i)] : [])),
};

function session(r: Json): RecordedSession {
  const config = obj(typeof r.model_config === 'string' ? parseJson(r.model_config) : r.model_config);
  const delegatedBy = str(config._delegate_from), before = str(r.parent_session_id);
  const child = !!delegatedBy || r.source === 'subagent';
  const turns = chatTurns(list(r.messages), child, { received: arrival, called });
  const title = str(r.title), profile = str(r.profile_name);
  // Every agent of an install has one chat with this title for messages from the others.
  const name = title === 'Bot Chat' && profile ? (profile === 'default' ? 'hermes' : profile) : title;
  const parent = delegatedBy ?? (child ? before : undefined);
  return {
    id: String(r.id),
    harness: 'hermes-agent',
    turns: messages(delegations(turns)),
    started: started(turns),
    ...(child && str(config._subagent_id) && { alias: str(config._subagent_id) }),
    ...(name && { name }),
    ...(child && { role: 'subagent' }),
    ...(str(r.model) && { model: str(r.model) }),
    ...(parent && { parent: { session: parent } }),
    ...(before && !child && { fork: { session: before } }),
  };
}

/** A finished delegation comes back as a user message, or as the answer of the call when that waited for it. */
const DELIVERED = /^\[ASYNC DELEGATION (?:BATCH )?COMPLETE — (\S+)\]/;
const TASK = /^--- (?:\S+ )?TASK \d+\/\d+:? ?([\s\S]*?)  \(status=.*\) ---$/m;
/** What newer versions put around the words of a subagent. */
const FRAME = /<subagent_result>\n.*\n\n([\s\S]*?)\n<\/subagent_result>/;
const unframed = (text: string) => FRAME.exec(text)?.[1] ?? text;
const TRANSCRIPT = /\nFull live transcript \(complete tool\/assistant trace\): .*\s*$/;

/** Hermes names the call a report belongs to, but not the session that wrote it. */
function delegations(turns: RecordedTurn[]): RecordedTurn[] {
  const calls = new Map<string, string | undefined>();
  for (const turn of turns) {
    if (turn.tool === 'delegate_task') {
      const answer = obj(parseJson(turn.output ?? '')), id = str(answer.delegation_id);
      if (id) calls.set(id, turn.call);
      const reports = list(answer.results).flatMap((r): Report[] => (str(obj(r).summary) ? [{ text: str(obj(r).summary), call: turn.call }] : []));
      if (reports.length) turn.reports = reports;
    }
    const text = turn.input ?? '', id = DELIVERED.exec(text)?.[1];
    if (!id || (turn.kind !== 'prompt' && turn.kind !== 'received')) continue;
    turn.kind = 'received';
    const single = text.split('\n--- RESULT ---\n')[1];
    const call = calls.get(id), parts = text.split(TASK).slice(1);
    turn.reports = single !== undefined ? [{ text: unframed(single), task: /^Original goal: (.*)$/m.exec(text)?.[1], call }] : parts.flatMap((task, i) => (i % 2 ? [] : [{ text: unframed(parts[i + 1]!.replace(TRANSCRIPT, '')), task, call }]));
  }
  return turns;
}

/** `delegate_task` answers with the ids of the agents it started, and each agent keeps its own. Going on with one answers the same way. */
const started = (turns: RecordedTurn[]): NonNullable<RecordedSession['started']> =>
  turns.flatMap(t => (t.tool === 'delegate_task' && !t.sent ? list(obj(parseJson(t.output ?? '')).subagent_ids).flatMap(id => (str(id) ? [{ session: str(id)!, call: t.call }] : [])) : []));

const SIGNATURE = /^Message from 🤖 .*? \(@[^)]*\): (?:\[no reply needed\] )?/;
const STEER = /^\[OUT-OF-BAND USER MESSAGE[^\]]*\]\n([\s\S]*)\n\[\/OUT-OF-BAND USER MESSAGE\]$/;

/** A message from another agent keeps the id of its delivery, and so does the answer of the call that sent it. */
function arrival(turn: RecordedTurn, m: Json) {
  const text = turn.input!, id = /^bot:(.+)$/.exec(str(m.platform_message_id) ?? '')?.[1];
  if (id) Object.assign(turn, { kind: 'received', arrived: id, message: text.replace(SIGNATURE, '') });
  else if (m.display_kind === 'process_complete' || text.startsWith('[IMPORTANT: Background process ')) turn.kind = 'received';
  const steered = STEER.exec(text.trim())?.[1];
  if (steered) turn.message = steered;
}

/** A lead can correct an agent while it works, or go on with one that has finished. */
function called(turn: RecordedTurn, args: Json) {
  if (turn.tool !== 'delegate_task' || !/^(steer|continue)$/.test(str(args.action) ?? '') || !str(args.subagent_id)) return;
  turn.sent = [{ session: str(args.subagent_id), text: str(args.message) }];
  delete turn.tasks;
}

/** Links `message_agent` with its answers, which come back as the output of a background process. */
function messages(turns: RecordedTurn[]): RecordedTurn[] {
  for (const turn of turns) {
    const output = obj(parseJson(turn.output ?? ''));
    if (turn.sent && output.error) turn.failed = true;
    if (turn.tool === 'message_agent') {
      const sent = [output, ...list(output.fan_out).map(obj)].flatMap(a => (str(a.delivery_id) && str(a.to) && !a.error ? [{ id: str(a.delivery_id) }] : []));
      if (sent.length) turn.sent = sent;
    }
    const told = turn.kind === 'received' ? turn.input : turn.tool === 'process' ? str(output.output) ?? turn.output : undefined;
    const answers = (told ?? '').split('\n').flatMap((line): Report[] => {
      const a = line.startsWith('{') ? obj(parseJson(line)) : {};
      return [a, ...list(a.replies).map(obj)].flatMap(r => (str(r.delivery_id) && str(r.reply) ? [{ answers: str(r.delivery_id), text: str(r.reply) }] : []));
    });
    if (!answers.length) continue;
    turn.reports = [...(turn.reports ?? []), ...answers];
    if (turn.kind === 'received') turn.title = firstLine(answers[0]!.text ?? '');
  }
  return turns;
}

function trajectory(r: Json, path: string, i: number): RecordedSession {
  const file = path.split(/[\\/]/).at(-1)!.replace(/\.jsonl?$/, '');
  const turns = chatTurns(list(r.conversations), false);
  return { id: `${file}/${typeof r.prompt_index === 'number' ? r.prompt_index : i + 1}`, harness: 'hermes-agent', turns, ...(str(r.model) && { model: str(r.model) }) };
}
