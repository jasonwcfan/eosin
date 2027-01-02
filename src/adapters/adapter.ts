import type { RecordedSession } from '../recording.ts';

/** One file of a recording, already parsed: every line of a JSONL file, or the single value of a JSON file. */
export interface SourceFile {
  path: string;
  records: unknown[];
  /** Reads a JSON file that lies near this one, or the lines of a JSONL file, given a relative path. Undefined when there is none. */
  sibling(path: string): unknown;
}

export interface Adapter {
  /** The value for `--format`. */
  id: string;
  /** What it reads, in words. */
  reads: string;
  /** Files that belong to this format but hold no session of their own. */
  ignores?: RegExp;
  detect(file: SourceFile): boolean;
  read(file: SourceFile): RecordedSession[];
}
