# Adapters

An adapter reads the files of one tool. Eosin tries each one in turn and takes the first that recognizes a file.

| `--format` | Reads | Finds subagents through |
| --- | --- | --- |
| `claude` | Claude Code transcripts, `claude -p --output-format stream-json` | files in `subagents/`, `parent_tool_use_id` |
| `codex` | Codex rollout files | the parent thread in each file's first line |
| `grok` | Grok Build sessions | the parent's own notes |
| `pi` | Pi sessions | results of the subagent extension |
| `hermes` | Hermes Agent's `state.db`, its export, trajectory files | the parent session |
| `chat` | chat messages in the OpenAI, Anthropic or ShareGPT form | `parent_id`, `parent_call_id` |

## Open-weight models and your own agent loop

Save the messages you already send to the model. One conversation per file, or one per line of a JSONL file:

```json
{
  "id": "researcher", "name": "researcher", "role": "worker", "model": "qwen3.8-27b",
  "parent_id": "lead", "parent_call_id": "call_2",
  "messages": [
    { "role": "user", "content": "Find three examples.", "timestamp": "2026-11-17T14:00:32Z" },
    { "role": "assistant", "reasoning_content": "Tickets first.", "timestamp": "2026-11-17T14:00:48Z",
      "tool_calls": [{ "id": "call_7", "function": { "name": "search_tickets", "arguments": "{\"query\":\"export\"}" } }] },
    { "role": "tool", "tool_call_id": "call_7", "content": "14 tickets", "timestamp": "2026-11-17T14:03:55Z" }
  ]
}
```

Only `messages` is required. With `timestamp` on the messages you also get bar heights, replay and the list of slow turns. `<think>` and `<tool_call>` tags inside the text are understood. `is_error: true` on a tool message marks the call as failed. [examples/release-notes.jsonl](../examples/release-notes.jsonl) is a complete run.

## Write an adapter

1. Copy the smallest one, `src/adapters/pi.ts`, and export an `Adapter`: `detect` says whether a file is yours, `read` returns its sessions. `TurnList` in `shared.ts` matches results to calls, and `toolTurn` sorts a call into action, lookup, sent or subagent by its name.
2. Add it to `ADAPTERS` in `src/adapters/index.ts`, before `chat`, which accepts almost anything.
3. Say who started whom if the format knows: `parent` on the child, or `started` on the parent. Without an exact call, the task's text and then the time decide.
4. Add a small cleaned recording to `test/fixtures` and a case to `test/adapters.test.ts`.
