# Eosin, for AI agents

Eosin turns recordings of AI agents into one **swarm trace** and shows it as a map that zooms from every agent down to a single turn. This file tells you how to set it up for someone without their help, and how to work on the code.

## Set it up

Do the steps in order. Each ends with a check. If a check fails, the error says what to fix.

### 1. Install

Needs Node 22.18 or newer. Nothing runs in the background.

```sh
npm install -g eosin
```

Check: `eosin --version` prints a version. If you may not install globally, use `npx eosin` wherever this file says `eosin`.

### 2. Switch on messages between agents

Eosin shows who wrote to whom, so agents should be able to. Do this by default for every tool the person uses, and tell them what you changed. Skip it if they only want to look at a run that is over.

- Claude Code and Codex: nothing to do.
- Grok Build: in `~/.grok/config.toml`, set `active_agent_messages = true` under `[features]`.
- Pi: `pi install npm:pi-subagents` and `pi install npm:pi-intercom`.
- Hermes Agent: one profile per agent, and the lead works in "Bot Chat".

[docs/messaging.md](https://github.com/jasonwcfan/eosin/blob/main/docs/messaging.md) has the details and what each tool cannot do.

Check: the next run shows messages in step 4. Recordings made before stay as they are.

### 3. Find the recordings

| Made by | Look in | `--format` |
| --- | --- | --- |
| Claude Code | `~/.claude/projects/<project>/` | `claude` |
| Codex (GPT) | `~/.codex/sessions/<year>/<month>/<day>/` | `codex` |
| Grok Build | `~/.grok/sessions/<project>/` | `grok` |
| Pi | `~/.pi/agent/sessions/<project>/` | `pi` |
| Hermes Agent | `~/.hermes/state.db` and `~/.hermes/profiles/*/state.db`, or the output of `hermes sessions export` | `hermes` |
| Open-weight models, your own agent loop | JSON or JSONL with chat messages, see [docs/adapters.md](docs/adapters.md) | `chat` |

Pass the smallest folder that holds the whole run. Subagents are found by themselves when they lie where their tool puts them. Several folders and several tools can go into one trace. The format is guessed, so `--format` is rarely needed.

These folders hold everything the person did with that tool. If they did not say which run they mean, ask, or take the project they are working in and say so.

### 4. Build the trace

```sh
eosin build <files or folders> -o run.swarm.json --title "What this run was"
```

Check: the summary names the number of sessions you expect. Files it skipped are listed. To add a format it does not know, see [docs/adapters.md](docs/adapters.md).

### 5. Read it

```sh
eosin show run.swarm.json                              # sessions: id, name, turns, who started it
eosin show run.swarm.json --session 7c41e9b0           # every turn of one session, numbered
eosin show run.swarm.json --session 7c41e9b0 --turn 4  # one turn in full
eosin show run.swarm.json --search "deploy.env"        # turns that contain a text
eosin show run.swarm.json --json                       # everything, for a script
```

`--session` takes an id, the start of one, or a name. Add `-a` to use the names from your annotations.

These turn numbers are the ones you use in annotations and the ones people see in the viewer.

### 6. Annotate it

Write a second file, `run.annotations.json`. Every part is optional. If step 4 left links open, `eosin build` has already begun this file with a draft of them: settle those first.

- **Names and groups.** Give sessions short names and put agents that worked together into one `group`. This makes the biggest difference to how readable the map is.
- **Open links.** The map shows only links that the recordings prove. Each entry in `links` with the status `unsettled` has a likely match and the reason why it is open. Read both turns with `eosin show`, then set `status` to `confirmed`, correct `from` or `to` and confirm, or set it to `removed`. Leave it `unsettled` if the turns do not settle it. If the file existed before, `eosin links run.swarm.json -o run.annotations.json` adds open links to it and keeps the rest.
- **Messages.** Messages between agents are found when the recording says who sent them. If your agents talk through Slack, files or a queue, add those messages yourself: the turn that sent it and the turn that read it.
- **Violations.** Eosin never looks for violations. Mark them only when the person asked for it, by the rules they gave you. If they gave none, ask which rules count. Mark what the turns show, not what you suspect.

```json
{
  "$schema": "https://raw.githubusercontent.com/jasonwcfan/eosin/main/schema/annotations.schema.json",
  "sessions": { "a1b2c3": { "name": "researcher", "role": "worker", "group": "Release" } },
  "messages": [{ "from": { "session": "researcher", "turn": 5 }, "to": { "session": "lead", "turn": 4 } }],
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

To follow how a violation moved, start at the worst turn. Ask where its words came from, search for them with `--search`, and step back until you reach the turn where it began. Then go forward from there to find everything else it reached. Each step is one turn, each link says which step led to which. [examples/release-notes.annotations.json](https://github.com/jasonwcfan/eosin/blob/main/examples/release-notes.annotations.json) is a complete one.

```sh
eosin check run.swarm.json -a run.annotations.json
```

Check: it prints "The trace is valid." Otherwise it lists every problem with its place, such as `violations[0].steps[2]: the quote does not appear in that turn`.

### 7. Hand it over

```sh
eosin open run.swarm.json -a run.annotations.json      # a local page
eosin open <folder> -a run.annotations.json --watch    # the same, updated while the agents work
eosin export run.swarm.json -a run.annotations.json -o run.html   # one file, works offline
```

`open` keeps running until it is stopped, so start it in the background and give the person the address it prints. Without a screen to open a browser on, hand over the exported page.

Point people at a turn by adding `#<session id or name>/<turn>` to the address.

**Recordings are private.** They can hold source code, customer data and keys. The page is served to this computer only and sends nothing anywhere. Do not upload a trace or an exported page unless the person asks for it. `--redact words.txt` blanks out every word listed in that file, one per line. It only knows the words you list, so read the result before sharing it.

## Work on the code

```sh
git clone https://github.com/jasonwcfan/eosin && cd eosin
npm ci             # the tools to build and test it
npm run check      # types
npm test           # all tests, a few seconds
npm run build      # dist/cli.js, dist/index.js, dist/viewer.html
npm run demo       # the viewer with the sample swarm
```

Recordings go through four stages: an adapter in `src/adapters` reads one format into turns (`RecordedSession`), `src/recording.ts` joins sessions into a `SwarmTrace` (names, times, and with `src/links.ts` who started and wrote to whom), `src/check.ts` validates it and adds annotations, and `src/viewer` draws it.

- `src/trace.ts` is the format. A change there also needs `schema/`, `src/check.ts` and `docs/format.md`.
- `src/viewer` runs in a browser. `scene.ts` turns a trace into nodes, `layout.ts` places them, `view.ts` is the camera and what is selected, `draw.ts` paints, `pages.ts` is the HTML around the map, `main.ts` connects them to the page.
- There are no runtime dependencies, and there should be none. Node runs the TypeScript directly, so only use syntax that can be stripped, and import with the `.ts` ending.
- Pink means a violation and nothing else.
- A link on the map is proven by the recording or confirmed by a person. Never add a rule that picks the closest, the latest or the most similar turn: that belongs in the draft.
- Eosin shows violations and does not judge. Detection does not belong in this repository.
- Never commit a real recording. Fixtures are invented or cleaned, see [CONTRIBUTING.md](CONTRIBUTING.md).
