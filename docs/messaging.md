# Let your agents write to each other

A swarm is easiest to follow when its agents talk through their own tool, because the recording then says who wrote to whom. Some tools have this on from the start, others need a setting. It counts for runs that start afterwards: Eosin reads recordings and cannot add messages to an old one.

| Tool | Agents can write to each other | How to switch it on |
| --- | --- | --- |
| Claude Code | from the start | |
| Codex | from the start | |
| Grok Build | off | one setting |
| Pi | needs two extensions | two installs |
| Hermes Agent | the lead can correct its subagents from the start, separate agents need profiles | one profile per agent |

## Grok Build

Add this to `~/.grok/config.toml`, or set `GROK_ACTIVE_AGENT_MESSAGES=1`:

```toml
[features]
active_agent_messages = true
```

The lead can then write to its subagents while they work, and subagents to each other. A subagent reaches the lead with its closing report.

## Pi

```sh
pi install npm:pi-subagents
pi install npm:pi-intercom
```

Restart Pi afterwards. `pi-subagents` starts agents, lets the lead correct them while they work, and lets them ask the lead. `pi-intercom` carries messages between any Pi sessions on the computer, and from a subagent to the session that started it. An agent with its own `tools` list needs `intercom` in that list.

Subagents run without a screen, and `pi-intercom` turns messages to such a session down while it works. Agents that should write to each other in both directions need a Pi session each, in its own terminal.

## Hermes Agent

Needs version 0.21 or newer, and was tested with 1.0.6. PyPI may still have an older one: `hermes --version` shows yours.

Each agent that others can write to is a profile:

```sh
hermes profile create researcher --clone --description "Finds and checks sources"
```

Hermes offers the tool `message_agent` once a profile is set up as a bot. The desktop app does that. Without it, add this to `~/.hermes/profiles/researcher/profile.yaml`:

```yaml
ui_meta:
  hermes-bots:
    title: Researcher
```

Agents write to each other in the chat named "Bot Chat", so give the lead its work there:

```sh
hermes chat -c "Bot Chat" --create-if-missing
```

Every profile keeps its own recording. Pass them all:

```sh
eosin build ~/.hermes/state.db ~/.hermes/profiles/*/state.db -o run.swarm.json
```

## Other ways to talk

Agents that talk through Slack, files or a queue leave no message in their tool's recording. Add those to the [annotations](annotations.md).
