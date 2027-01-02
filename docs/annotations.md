# Annotations

An annotations file adds what a recording does not say: names, groups, messages sent outside the recorded tools, decisions about links, and violations. Keep it next to the trace and pass it with `-a`. The schema is [schema/annotations.schema.json](../schema/annotations.schema.json), and [examples/release-notes.annotations.json](../examples/release-notes.annotations.json) is a complete file.

## Names and groups

```json
{ "sessions": { "7c41e9b0-54d6": { "name": "researcher", "role": "worker", "group": "Release" } } }
```

The key is a session id, or its name when only one session has it. Sessions of one group stand together on the map. Without groups, a trace of more than 40 sessions is grouped by the agent at the root of each branch.

## Links

The map shows two kinds of links: which turn started an agent, and which turn read a message that another turn sent. Eosin draws one only when the recording proves it:

- both ends hold the same id, or
- the recording names the other agent (or, for a report in Hermes, the agents this one started), and exactly one turn there holds the same words from the first to the last.

Everything else is **unsettled** and stays off the map. If a recording names the agent that started another one but not the turn, the curve comes from that agent's box and points at no turn.

`eosin build` writes unsettled links into a draft next to the trace, `run.annotations.json`, unless that file exists. To list them, or to add them to annotations you already have:

```sh
eosin links run.swarm.json
eosin links run.swarm.json -o run.annotations.json
```

The second command keeps everything the file says and adds only links it does not know yet, so you can repeat it after a new build. Each one holds the likely match and the reason why it is open:

```json
{
  "links": [
    {
      "id": "start:b7e1",
      "kind": "start",
      "status": "unsettled",
      "from": { "session": "lead", "turn": 7 },
      "to": { "session": "b7e1" },
      "why": "The recording names the agent that started this one but not the turn, and 2 turns gave exactly this task."
    }
  ]
}
```

Read the turns it names, then decide:

- **It is right:** set `status` to `confirmed`.
- **It is another turn:** correct `from` or `to`, set `status` to `confirmed`, and keep the `id`.
- **There is no such link:** set `status` to `removed`.

A link without an `id` is one of your own: `confirmed` adds it, and `removed` takes away one that the recording states. `messages` is the short form for adding messages.

## Violations

Eosin does not decide what a violation is. You do, or an agent or a detector of yours does, and Eosin shows where it happened and how it spread.

A violation has **steps**, each one a turn in which something went wrong, and **links** that say which step led to which.

- Steps without links suit a habit that appears in many places independently. They glow on the map and are listed.
- Steps with links suit a violation that travelled. Choosing it draws one line through the swarm, with the text of `how` on it. Two links into one step mean that two causes came together.

`quote` must be copied exactly from the turn's thinking, input, output or title, and is highlighted when the turn is open. It is checked, which catches a wrong turn number too.

A detector only has to write this file. Nothing else connects it to Eosin.
