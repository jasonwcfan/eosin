import type { Adapter } from './adapter.ts';
import { chat } from './chat.ts';
import { claude } from './claude.ts';
import { codex } from './codex.ts';
import { grok } from './grok.ts';
import { hermes } from './hermes.ts';
import { pi } from './pi.ts';

/** Asked in this order. `chat` comes last, because it accepts almost any list of messages. */
export const ADAPTERS: readonly Adapter[] = [claude, codex, grok, pi, hermes, chat];
