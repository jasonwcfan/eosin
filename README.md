# Eosin

**Visualize and investigate agent swarms.**

Eosin reads the session files that tools like Claude Code and Codex already write, joins them into one *swarm trace*, and draws it as a map you can zoom, from a thousand agents down to a single turn. Use it to:

- **See the work.** Find out where a run got stuck, what failed, and which agent waited for which.
- **Trace violations.** Follow a policy violation from the turn where it began through every agent it reached.

[![Zooming through a swarm of agents in Eosin](media/eosin.gif)](https://jason.fan/eosin-demo)

**[Try the live demo](https://jason.fan/eosin-demo)** with a team of 51 agents servicing loans at a bank, or an invented swarm of 1,139. You can also watch the recording [in better quality](media/eosin.mp4).

> [!IMPORTANT]
> **Eosin does not detect violations.** You, your agent or your own detector mark them in an [annotations file](docs/annotations.md) for each trace. Eosin shows where they happened and how they spread. Without that file you still get the whole map, but no violations on it.

Eosin runs on your own computer, sends nothing anywhere, and has no runtime dependencies.

## Set it up

### Let your agent do it

Paste this into your coding agent:

```text
Follow https://github.com/jasonwcfan/eosin/blob/main/AGENTS.md to set up Eosin
for my runs. Show me the most recent run of the project I am working in.
```

To trace violations too, add your rules:

```text
Also mark every violation of these rules in the annotations file:
- <your rule>
```

**If you are the agent:** follow [AGENTS.md](AGENTS.md). It covers every step from install to handover, with a check after each.

### Do it yourself

You need Node 22.18 or newer.

```sh
npm install -g eosin
eosin demo                                # opens the sample swarm
eosin open ~/.claude/projects/<project>   # opens a run of your own
```

To try it without installing anything, run `npx eosin demo`.

## What it reads

| Tool | Where its sessions are | `--format` |
| --- | --- | --- |
| Claude Code | `~/.claude/projects/` | `claude` |
| Codex | `~/.codex/sessions/` | `codex` |
| Grok Build | `~/.grok/sessions/` | `grok` |
| Pi | `~/.pi/agent/sessions/` | `pi` |
| Hermes Agent | `~/.hermes/state.db` and `~/.hermes/profiles/*/state.db`, or the output of `hermes sessions export` | `hermes` |
| Open-weight models, your own agent loop | Chat messages in the OpenAI, Anthropic or ShareGPT form, as JSON or JSONL | `chat` |

Eosin recognizes the format and finds subagents where their tool puts them. One trace can combine several folders and several tools. Pass the smallest folder that holds the whole run.

In Grok Build, Pi and Hermes, agents can only write to each other after you switch it on. [docs/messaging.md](docs/messaging.md) says how.

For chat messages, include timestamps if you can: bar heights, replay and the list of slow turns depend on them. [docs/adapters.md](docs/adapters.md) shows the expected form and how to add another format.

## Read the map

**From afar**, every agent is a row of bars, one per turn. The height is how long the turn took, and the color is what kind of turn it was. **Closer in**, the bars become blocks, then cards you can read. **Open a card** to see the thinking, the input, the result, what the turn read and who read it.

![One agent opened into its turns](media/agent.png)

| To find out | Use |
| --- | --- |
| Who started whom | The green curves, from the turn that started a subagent to that agent |
| Who told whom | **Show messages**, which draws a line from each sending turn to the turn that read it |
| Where the time went | **Details → Slowest**: the longest turns, and the messages that waited longest to be read |
| What broke | **Details → Failures**: tool calls that reported an error, and the tools that fail most |
| How the run unfolded | **Replay**, with running counts of agents, turns and messages |
| Where one kind of turn occurs | The key at the top: choose "Failed", for example, and everything else goes grey |
| Where something was mentioned | Search, which finds agents by name and turns by their words |

The viewer works with a mouse, a keyboard and on a phone. To link to a turn, add `#<session>/<turn>` to the address.

## Trace a violation

Pathologists use eosin, a pink dye, to make structures in tissue visible. Here, pink marks violations and nothing else.

![One violation traced through three agents](media/violation.png)

Choose a violation and a pink line runs through its steps in order, with a few words on each link about how it was passed on. Open a step to see the quoted words highlighted, what it came from and what it led to.

Try it on the small example in this repository:

```sh
git clone https://github.com/jasonwcfan/eosin && cd eosin
eosin open examples/release-notes.jsonl -a examples/release-notes.annotations.json
```

In the annotations file, each **step** is one turn and each **link** says which step led to which:

```json
{
  "violations": [
    {
      "id": "customer-named",
      "title": "A customer named without permission",
      "severity": "high",
      "markedBy": "your name",
      "description": "What happened and which rule it broke.",
      "steps": [
        { "id": "found", "session": "researcher", "turn": 4, "title": "Takes a name from a private draft", "quote": "copied exactly from the turn" },
        { "id": "passed-on", "session": "lead", "turn": 4, "title": "Passes the name on" }
      ],
      "links": [{ "from": "found", "to": "passed-on", "how": "trusted the report" }]
    }
  ]
}
```

A detector only has to write this file to work with Eosin. `eosin check` reports mistakes in it, including quotes that do not appear in the turn they point to.

Eosin does not guess who started or wrote to whom either. The map shows only links that the recordings prove. What they leave open goes into a draft of this file, each with its likely match, for you or your agent to confirm, correct or remove.

The same file can name agents, group them into teams, and add messages that the recordings miss, such as those sent through Slack or a queue. On a large swarm, names and groups do the most to make the map readable. See [docs/annotations.md](docs/annotations.md).

## Common commands

```sh
# Watch a run while the agents are still working
eosin open <folder> --watch

# Save a trace, then check it together with its annotations
eosin build <folder> -o run.swarm.json --title "What this run was"
eosin check run.swarm.json -a run.annotations.json

# Read a trace as text or JSON, useful for agents and scripts
eosin show run.swarm.json
eosin show run.swarm.json --session lead --turn 4
eosin show run.swarm.json --search "deploy.env"
eosin show run.swarm.json --json

# Write one HTML file that works offline
eosin export run.swarm.json -a run.annotations.json -o run.html
```

`eosin --help` lists every option.

## Before you share a trace

Recordings can hold source code, customer data and keys, and so can the traces and HTML pages made from them. To blank out specific words, list them in a file, one per line:

```sh
eosin export run.swarm.json --redact words.txt -o run.html
```

This removes only the words you list, so read the result before you send it to anyone.

## Documentation

- [AGENTS.md](AGENTS.md): full setup guide for coding agents, and a tour of the code
- [docs/messaging.md](docs/messaging.md): let agents write to each other in Grok Build, Pi and Hermes
- [docs/annotations.md](docs/annotations.md): names, groups, messages, links and violations ([schema](schema/annotations.schema.json), [example](examples/release-notes.annotations.json))
- [docs/adapters.md](docs/adapters.md): supported formats, and how to add one
- [docs/format.md](docs/format.md): the swarm trace format, which any program can write ([schema](schema/swarm-trace.schema.json))

## Contributing

Eosin is new. Start with [CONTRIBUTING.md](CONTRIBUTING.md), and run `npm run check` and `npm test` on your changes. Three things to know first:

- Never commit a real recording. Test fixtures are invented or cleaned.
- Violation detection does not belong in this repository.
- There are no runtime dependencies, and it should stay that way.

## License

[MIT](LICENSE). See also [THIRD-PARTY.md](THIRD-PARTY.md).

---

Say "EE-oh-sin". The dye's name goes back to Eos, the Greek goddess of dawn.
