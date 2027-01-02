# The swarm trace format

A swarm trace is one JSON file that holds everything a group of agents did over a period of time. `eosin build` writes it, and any program can. The schema is [schema/swarm-trace.schema.json](../schema/swarm-trace.schema.json), and `eosin check` explains every problem it finds.

```json
{
  "format": "swarm-trace",
  "version": 1,
  "title": "Release notes for 4.2",
  "sessions": [
    {
      "id": "lead", "name": "lead", "role": "planner", "group": "Release", "model": "qwen3.8-27b",
      "turns": [
        { "kind": "prompt", "title": "Write the release notes", "input": "Write the release notes for version 4.2.", "at": "2026-11-17T14:00:00Z" },
        { "kind": "subagent", "title": "Starts the researcher", "tool": "spawn_agent", "at": "2026-11-17T14:00:10Z", "durationMs": 352000 }
      ]
    },
    {
      "id": "researcher", "name": "researcher",
      "startedBy": { "session": "lead", "turn": 2 },
      "turns": [{ "kind": "received", "title": "Find three examples", "at": "2026-11-17T14:00:32Z" }]
    }
  ],
  "messages": [],
  "violations": []
}
```

**Sessions.** One session is one agent at work. Subagents are sessions like any other, with `startedBy` pointing at the turn that started them. Without a `turn`, it says only which agent did. A session that went on from an earlier one, such as a fork or a resumed conversation, has `continues` and holds only its own turns.

**Turns.** One turn is one tool call with its result, one message that came in, or one text the agent wrote. They count from 1. A call and its result are one turn because that is how people read them.

| `kind` | Meaning |
| --- | --- |
| `prompt` | A person wrote to the agent |
| `received` | Another agent wrote to it |
| `sent` | It wrote to an agent or a person |
| `action` | A tool call that may have changed something |
| `lookup` | A tool call that only read something |
| `subagent` | It started, steered or waited for another agent |
| `note` | It wrote a text, such as its closing answer |

`at` is when the turn began, and `durationMs` how long it took until its result was there, thinking included. Leave both out when they are unknown. `failed` means that the tool itself reported an error.

**Messages.** Each joins the turn that sent something with the turn in which another agent first read it.

**Unsettled links.** `unsettled` lists what the recordings leave open, each with the likely match and the reason. The viewer does not show them. See [annotations.md](annotations.md#links).

**Violations.** See [annotations.md](annotations.md). They can be part of the trace or come from a file of their own.
