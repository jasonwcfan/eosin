/** The swarm trace: one file that records what a group of agents did over a period of time. */

export const FORMAT = 'swarm-trace';
export const VERSION = 1;

/** What a turn is, which decides its color and icon in the viewer. */
export const TURN_KINDS = ['prompt', 'received', 'sent', 'action', 'lookup', 'subagent', 'note'] as const;
export type TurnKind = (typeof TURN_KINDS)[number];

/** Points at one turn. `turn` counts from 1, exactly as the viewer and `eosin show` number them. */
export interface TurnRef {
  session: string;
  turn: number;
}

export interface Turn {
  kind: TurnKind;
  /** When the turn began, ISO 8601. Left out when the source recorded no times. */
  at?: string;
  durationMs?: number;
  title: string;
  tool?: string;
  /** The model's visible reasoning before this turn. */
  thinking?: string;
  /** The message text, or the arguments of the tool call. */
  input?: string;
  /** What the tool returned. */
  output?: string;
  /** The tool itself reported an error. */
  failed?: boolean;
}

export interface Session {
  id: string;
  name: string;
  role?: string;
  /** Sessions of one group stand together on the map. */
  group?: string;
  model?: string;
  /** The program that ran the agent, such as `claude-code`. */
  harness?: string;
  /** The turn of another session that started this one. */
  startedBy?: TurnRef;
  /** The turn of another session that this one went on from. Earlier turns are not repeated here. */
  continues?: TurnRef;
  turns: Turn[];
}

/** One message: the turn that sent it and the turn in which another agent first read it. */
export interface Message {
  from: TurnRef;
  to: TurnRef;
}

export interface ViolationStep extends TurnRef {
  id: string;
  /** What went wrong in this turn, in a few words. */
  title: string;
  note?: string;
  /** Words copied from the turn, highlighted when it is open. */
  quote?: string;
}

/** How a violation moved from one step to the next. `from` and `to` are step ids. */
export interface ViolationLink {
  from: string;
  to: string;
  how?: string;
}

/** Eosin never finds violations by itself. Each one is written by a person or an agent. */
export interface Violation {
  id: string;
  title: string;
  description?: string;
  severity?: 'low' | 'medium' | 'high';
  /** Who or what marked it. */
  markedBy?: string;
  steps: ViolationStep[];
  links?: ViolationLink[];
}

export interface SwarmTrace {
  format: typeof FORMAT;
  version: typeof VERSION;
  title: string;
  description?: string;
  sessions: Session[];
  messages: Message[];
  violations: Violation[];
}

/** What a person or an agent adds to a trace at setup. */
export interface Annotations {
  title?: string;
  description?: string;
  sessions?: Record<string, Partial<Pick<Session, 'name' | 'role' | 'group' | 'model' | 'startedBy'>>>;
  messages?: Message[];
  violations?: Violation[];
}

export const turnRef = (r: TurnRef) => `${r.session} turn ${r.turn}`;
