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

/** Points at a session, and at one of its turns if that is known. */
export interface SessionRef {
  session: string;
  turn?: number;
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
  /** The turn of another session that started this one. Without `turn`, only the session is known. */
  startedBy?: SessionRef;
  /** The turn of another session that this one went on from. Earlier turns are not repeated here. Without `turn`, only the session is known. */
  continues?: SessionRef;
  turns: Turn[];
}

/** One message: the turn that sent it and the turn in which another agent first read it. */
export interface Message {
  from: TurnRef;
  to: TurnRef;
}

/**
 * A link that a recording leaves open. `from` and `to` are the likely match, never more than that:
 * the viewer does not show it until the annotations confirm it.
 */
export interface UnsettledLink {
  /** Stays the same when the trace is built again. */
  id: string;
  /** `start`: the turn `from` started the session `to`. `message`: the turn `from` sent what the turn `to` read. */
  kind: 'start' | 'message';
  from: TurnRef;
  to: SessionRef;
  /** What the recording says and what it leaves open. */
  why: string;
}

/** A decision about one link. The draft that Eosin writes holds unsettled ones to look at. */
export interface LinkNote {
  /** The id of the unsettled link this answers. Not needed for a link of your own. */
  id?: string;
  kind: 'start' | 'message';
  /** Only `confirmed` links show. `removed` also takes away one that the recording states. */
  status: 'unsettled' | 'confirmed' | 'removed';
  from: TurnRef;
  to: SessionRef;
  why?: string;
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
  /** Links the recordings leave open, for `eosin links`. */
  unsettled?: UnsettledLink[];
}

/** What a person or an agent adds to a trace at setup. */
export interface Annotations {
  $schema?: string;
  title?: string;
  description?: string;
  sessions?: Record<string, Partial<Pick<Session, 'name' | 'role' | 'group' | 'model' | 'startedBy'>>>;
  messages?: Message[];
  links?: LinkNote[];
  violations?: Violation[];
}

export const turnRef = (r: SessionRef) => (r.turn === undefined ? r.session : `${r.session} turn ${r.turn}`);
