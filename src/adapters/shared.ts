import type { TurnKind } from '../trace.ts';
import { firstLine } from '../recording.ts';
import type { RecordedTurn } from '../recording.ts';

export type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
export const obj = (v: unknown): Json => (isObject(v) ? v : {});
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Accepts ISO strings, seconds and milliseconds. */
export function time(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : NaN;
  return Math.abs(n) <= 8.64e15 ? n : undefined;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The readable text of a message's content, whatever its provider calls the blocks. */
export function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (isObject(content)) return str(content.text) ?? textOf(content.content ?? '');
  return list(content)
    .map(b => {
      const block = obj(b);
      const type = str(block.type) ?? '';
      if (/image/.test(type)) return '[image]';
      if (type === 'encrypted_content') return '[encrypted by the provider]';
      return typeof b === 'string' ? b : str(block.text) ?? str(block.output_text) ?? (block.content === undefined ? '' : textOf(block.content));
    })
    .filter(Boolean)
    .join('\n');
}

/** Arguments as they would be read: the command or text itself when there is one, otherwise one line per field. */
export function argumentsText(args: unknown): string {
  const value = typeof args === 'string' ? parseJson(args) ?? args : args;
  if (!isObject(value)) return typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);
  const entries = Object.entries(value).filter(([, v]) => v !== undefined && v !== null && v !== '');
  const only = entries[0];
  if (entries.length === 1 && only && typeof only[1] === 'string') return only[1];
  return entries.map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n');
}

const RULES: [RegExp, TurnKind][] = [
  [/^(agent|task|sub_?agents?|spawn|spawn_(sub)?agent|delegate_task|wait_agent|wait|close_agent|resume_agent|list_agents|interrupt_agent|followup_task|agent_(spawn|wait|stop|message)|agents_.*)$/, 'subagent'],
  [/(^|_)(send|post|reply|message|email|comment|notify)(_|$)/, 'sent'],
  [/(^|_)(write|edit|replace|create|update|delete|remove|run|exec|apply|patch|insert)(_|$)/, 'action'],
  [/(^|_)(read|view|open|get|list|ls|glob|grep|search|find|fetch|lookup|query|web|browse|recall|cat|toolsearch|websearch|webfetch|describe|show)(_|$)/, 'lookup'],
];

/** `mcp__slack__slack_read_thread` reads as "slack read thread", `mcp__shell__bash` as "shell bash". */
function spoken(tool: string): string {
  const [name = tool, server] = tool.replace(/^mcp__/, '').split('__').reverse();
  return (server && !name.startsWith(server) ? `${server} ${name}` : name).replace(/_/g, ' ');
}

const plainName = (tool: string) => tool.replace(/^mcp__.+?__/, '').replace(/^.*[./]/, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();

/** Sorts a tool call by its name. Anything unknown counts as an action, because it may have changed something. */
export function kindOf(tool: string): TurnKind {
  const name = plainName(tool);
  return RULES.find(([pattern]) => pattern.test(name))?.[1] ?? 'action';
}

/** The first line of a script that does something, without the setup in front of it. */
function commandLine(script: string): string {
  const setup = /^\s*(cd\s+[^\s;&|]+|set\s+[-+]\S+(\s+pipefail)?|source\s+[^\s;&|]+|\.\s+[^\s;&|]+|export\s+[^\s;&|]+|mkdir\s+(-p\s+)?[^\s;&|]+)\s*(;|&&|$)\s*/;
  const quiet = /^(#|import\s|from\s+\S+\s+import\s|[\])}'"]|$)/;
  let inside = '';
  for (const line of script.split('\n')) {
    let rest = line.trim();
    while (setup.test(rest)) rest = rest.replace(setup, '');
    if (quiet.test(rest)) continue;
    // A script passed in the call says more than the program that runs it.
    const here = /^(python3?|node|ruby|perl|bash|sh)\b[^|;&]*<<-?\s*['"]?\w+['"]?$/.exec(rest);
    if (here && !inside) {
      inside = here[1]!;
      continue;
    }
    return inside ? `${inside}: ${rest}` : rest;
  }
  return script;
}

/** A tool call as a turn. The title says what it did: a given description, else the main argument. */
export function toolTurn(tool: string, args: unknown, more: Partial<RecordedTurn> = {}): RecordedTurn {
  const value = typeof args === 'string' ? parseJson(args) ?? args : args;
  const a = obj(value);
  const script = [a.command, a.cmd, a.script].find(v => typeof v === 'string') as string | undefined;
  const main = ['description', 'command', 'cmd', 'script', 'file_path', 'path', 'query', 'pattern', 'url', 'goal', 'task', 'message', 'text', 'prompt'].map(k => a[k]).find(v => typeof v === 'string' || Array.isArray(v)) ?? Object.values(a).find(v => typeof v === 'string');
  const said = firstLine(main !== undefined && main === script ? commandLine(script) : Array.isArray(main) ? main.filter(x => typeof x === 'string').join(' ') : str(main) ?? (typeof value === 'string' ? value : ''), 76);
  const label = spoken(tool);
  const kind = kindOf(tool), tasks = kind === 'subagent' ? tasksIn(a) : [];
  return { kind, tool, title: a.description && said ? said : said ? `${label}: ${said}` : label, input: argumentsText(value), ...(tasks.length && { tasks }), ...more };
}

/** The tasks a call hands to the agents it starts. */
const tasksIn = (a: Json): string[] => [...['prompt', 'task', 'goal', 'message'].map(k => str(a[k])), ...list(a.tasks).flatMap(t => (typeof t === 'string' ? [t] : tasksIn(obj(t))))].filter(t => t !== undefined);

/** Collects tool calls and matches each result to its call, also when results come back late or out of order. */
export class TurnList {
  readonly turns: RecordedTurn[] = [];
  private readonly calls = new Map<string, RecordedTurn>();
  private thought: string[] = [];

  think(text: string | undefined) {
    if (text?.trim()) this.thought.push(text.trim());
  }

  add(turn: RecordedTurn): RecordedTurn {
    if (this.thought.length && turn.kind !== 'prompt' && turn.kind !== 'received') {
      turn.thinking = [...this.thought, turn.thinking].filter(Boolean).join('\n\n');
      this.thought = [];
    }
    this.turns.push(turn);
    if (turn.call !== undefined) this.calls.set(turn.call, turn);
    return turn;
  }

  call(id: string | undefined): RecordedTurn | undefined {
    return id === undefined ? undefined : this.calls.get(id);
  }

  result(id: string | undefined, output: string, end?: number, failed?: boolean) {
    const turn = this.call(id);
    if (!turn) return;
    turn.output = output;
    if (end !== undefined) turn.end = end;
    if (failed) turn.failed = true;
  }

  /** Thinking that led to no further turn becomes a closing note. */
  finish(): RecordedTurn[] {
    if (this.thought.length) this.add({ kind: 'note', title: 'Thought without answering', time: this.turns.at(-1)?.end ?? this.turns.at(-1)?.time });
    return this.turns;
  }
}
