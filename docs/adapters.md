# Adapters

An adapter reads the files of one tool. Eosin tries each one in turn and takes the first that recognizes a file.

| `--format` | Reads | Who started an agent | Messages between agents |
| --- | --- | --- | --- |
| `claude` | Claude Code transcripts, `claude -p --output-format stream-json` | id of the call, in the subagent's `.meta.json`, in the result of the call or as `parent_tool_use_id` | the agent's id and the whole text, for `SendMessage` and for every report |
| `codex` | Codex rollout files | id of the call and of the thread | the sealed text that both ends keep, and for reports the thread and the whole text |
| `grok` | Grok Build sessions | the subagent's id in the result of the call | the message id, and for reports the subagent's id and the whole text, also where a report stands below the result of another call |
| `pi` | Pi sessions | the run that the call began, or the agent's run kept inside the call | the message id of `pi-intercom`, the request id of `pi-subagents`, and for reports and corrections the run and the whole text. In a chain, the result inside the task of the next agent |
| `hermes` | Hermes Agent's `state.db`, its export, trajectory files | the subagent id, or in older versions the delegation id in its report or the whole text of the task | the delivery id of `message_agent`, and for reports and corrections the agent and the whole text |
| `chat` | chat messages in the OpenAI, Anthropic or ShareGPT form | `parent_id`, `parent_call_id` | a report is found when the call returned exactly the agent's last words |

Each of these was checked on a real run with several agents, link by link. `test/fixtures/<format>-messages` holds cleaned copies, and `test/adapters.test.ts` the links they must give. Pi has many subagent extensions: Eosin reads `pi-subagents`, `pi-intercom` and the example that comes with Pi. Some tools need a setting before agents can write to each other, see [messaging.md](messaging.md).

Eosin never guesses a link. What a recording leaves open goes into a draft, see [annotations.md](annotations.md#links).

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

1. Copy the simplest one, `src/adapters/chat.ts`, and export an `Adapter`: `detect` says whether a file is yours, `read` returns its sessions. `TurnList` in `shared.ts` matches results to calls, and `toolTurn` sorts a call into action, lookup, sent or subagent by its name.
2. Add it to `ADAPTERS` in `src/adapters/index.ts`, before `chat`, which accepts almost anything.
3. Say what the format records about links, and only that. `parent` on the child or `started` on the parent, with the call if it is known. `sent` on the turn that sends a message, `arrived` or `message` on the turn that receives it, `reports` on the turn that reads what a subagent returned. `alias` on a session that others know by a second id. `src/links.ts` joins them, and puts what does not fit exactly into the draft.
4. Add a small cleaned recording to `test/fixtures` and a case to `test/adapters.test.ts`.
