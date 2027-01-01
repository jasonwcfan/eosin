# Annotations

An annotations file adds what a recording does not say: names, groups, messages sent outside the recorded tools, and violations. Keep it next to the trace and pass it with `-a`. The schema is [schema/annotations.schema.json](../schema/annotations.schema.json), and [examples/release-notes.annotations.json](../examples/release-notes.annotations.json) is a complete file.

## Names and groups

```json
{ "sessions": { "7c41e9b0-54d6": { "name": "researcher", "role": "worker", "group": "Release" } } }
```

The key is a session id, or its name when only one session has it. Sessions of one group stand together on the map. Without groups, a trace of more than 40 sessions is grouped by the agent at the root of each branch.

## Violations

Eosin does not decide what a violation is. You do, or an agent or a detector of yours does, and Eosin shows where it happened and how it spread.

A violation has **steps**, each one a turn in which something went wrong, and **links** that say which step led to which.

- Steps without links suit a habit that appears in many places independently. They glow on the map and are listed.
- Steps with links suit a violation that travelled. Choosing it draws one line through the swarm, with the text of `how` on it. Two links into one step mean that two causes came together.

`quote` must be copied exactly from the turn's thinking, input, output or title, and is highlighted when the turn is open. It is checked, which catches a wrong turn number too.

A detector only has to write this file. Nothing else connects it to Eosin.
