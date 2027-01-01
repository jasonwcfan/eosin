import type { RecordedSession } from '../recording.ts';
import type { Adapter } from './adapter.ts';
import { chatTurns } from './chat.ts';
import { isObject, list, obj, parseJson, str } from './shared.ts';
import type { Json } from './shared.ts';

const isSession = (r: unknown): r is Json => isObject(r) && typeof r.id === 'string' && typeof r.source === 'string' && r.started_at !== undefined && Array.isArray(r.messages);
const isTrajectory = (r: unknown): r is Json => isObject(r) && Array.isArray(r.conversations) && list(r.conversations).some(m => typeof obj(m).from === 'string') && (r.completed !== undefined || r.prompt_index !== undefined);

/** Hermes Agent: its session database, `hermes sessions export`, and saved trajectories. */
export const hermes: Adapter = {
  id: 'hermes',
  reads: 'Hermes Agent sessions (~/.hermes/state.db or `hermes sessions export`) with their subagents, and trajectory files',
  detect: file => file.records.some(r => isSession(r) || isTrajectory(r)),
  read: file => file.records.flatMap((r, i) => (isSession(r) ? [session(r)] : isTrajectory(r) ? [trajectory(r, file.path, i)] : [])),
};

function session(r: Json): RecordedSession {
  const config = obj(typeof r.model_config === 'string' ? parseJson(r.model_config) : r.model_config);
  const delegatedBy = str(config._delegate_from), before = str(r.parent_session_id);
  const child = !!delegatedBy || r.source === 'subagent';
  const parent = delegatedBy ?? (child ? before : undefined);
  return {
    id: String(r.id),
    harness: 'hermes-agent',
    turns: chatTurns(list(r.messages), child),
    ...(str(r.title) && { name: str(r.title) }),
    ...(child && { role: 'subagent' }),
    ...(str(r.model) && { model: str(r.model) }),
    ...(parent && { parent: { session: parent } }),
    ...(before && !child && { fork: { session: before } }),
  };
}

function trajectory(r: Json, path: string, i: number): RecordedSession {
  const file = path.split(/[\\/]/).at(-1)!.replace(/\.jsonl?$/, '');
  const turns = chatTurns(list(r.conversations), false);
  return { id: `${file}/${typeof r.prompt_index === 'number' ? r.prompt_index : i + 1}`, harness: 'hermes-agent', turns, ...(str(r.model) && { model: str(r.model) }) };
}
