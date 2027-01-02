import { clockOf, count, esc, number, readable, span } from './format.ts';
import type { Found, Insight } from './insight.ts';
import { iconSvg, LOOKS } from './kinds.ts';
import type { Scene, Step, Story, TurnNode } from './scene.ts';

export const TABS = ['violations', 'failures', 'slowest'] as const;
export type Tab = (typeof TABS)[number];

/** Turns are named `agent index.turn index` in the page, so any button can lead to one. */
export const key = (scene: Scene, t: TurnNode) => `${scene.agents.indexOf(t.agent)}.${t.index}`;
export const byKey = (scene: Scene, k: string): TurnNode | undefined => {
  const [a, t] = k.split('.').map(Number);
  return scene.agents[a!]?.turns[t!];
};

const firstLine = (s: string | undefined) => s?.split('\n').find(l => l.trim())?.trim().slice(0, 140) ?? '';
/** The line of a failed result that says what went wrong, or else its first. */
const reason = (s: string | undefined) => firstLine(s?.split('\n').find(l => /error|fail|denied|refused|not found|no such|timed? ?out|exception/i.test(l)) ?? s);
const when = (scene: Scene, t: TurnNode) => [t.agent.name, `turn ${number(t)}`, clockOf(scene)(t.time)].filter(Boolean).join(', ');
const row = (scene: Scene, t: TurnNode, title: string, more = '', side = '') =>
  `<button data-turn="${key(scene, t)}"><span>${esc(title)}<small>${esc(when(scene, t))}</small>${more && `<small class="more">${esc(more)}</small>`}</span>${side && `<em>${esc(side)}</em>`}</button>`;
const list = (rows: string[]) => `<div class="rows">${rows.join('')}</div>`;

export interface PanelState {
  scene: Scene;
  insight: Insight;
  tab: Tab;
  story: Story | undefined;
  step: Step | undefined;
  found: Found | undefined;
}

export function panelHtml(p: PanelState): string {
  const { scene, insight, found } = p;
  if (found) {
    const part = <T>(all: T[], what: string, most: number, show: (t: T) => string) =>
      all.length ? `<h3>${count(all.length, what)}${all.length > most ? `, the first ${most} listed` : ''}</h3>${list(all.slice(0, most).map(show))}` : '';
    return `<button class="back" data-unfind>‹ Details</button><h2>${found.agents.length + found.turns.length ? 'Results for' : 'Nothing found for'} “${esc(found.words)}”</h2>
      ${part(found.agents, 'agent', 20, a => `<button data-agent="${scene.agents.indexOf(a)}"><span>${esc(a.name)}<small>${esc([a.role, a.group.name, count(a.turns.length, 'turn')].filter(Boolean).join(', '))}</small></span></button>`)}
      ${part(found.turns, 'turn', 60, t => row(scene, t, t.turn.title))}`;
  }
  const numbers = { violations: scene.stories.length, failures: insight.failed.length, slowest: 0 };
  const names = { violations: 'Violations', failures: 'Failures', slowest: 'Slowest' };
  const tabs = `<div class="tabs" role="tablist">${TABS.map(t => `<button role="tab" data-tab="${t}" aria-selected="${t === p.tab}">${names[t]}${numbers[t] ? ` <b>${numbers[t]}</b>` : ''}</button>`).join('')}</div>`;
  return tabs + { violations, failures, slowest }[p.tab](p);
}

function violations({ scene, story, step }: PanelState): string {
  if (!scene.stories.length)
    return `<h2>No violations marked</h2><p>Eosin shows violations but does not look for them. You or an agent mark them in an annotations file, and each one then glows pink on the map.</p>
      <p class="gap">Run <code>eosin show</code> on the trace to list its turns, then <code>eosin build --annotations</code> to add yours.</p>`;
  const choices = `<div class="stories">${scene.stories.map((s, i) => {
    const agents = new Set(s.steps.map(q => q.node.agent)).size;
    return `<button data-story="${i}" aria-pressed="${s === story}"><span><b>${esc(s.violation.title)}</b><small>${[s.violation.severity && s.violation.severity[0]!.toUpperCase() + s.violation.severity.slice(1), count(agents, 'agent')].filter(Boolean).join(', ')}</small></span><em>${s.steps.length}</em></button>`;
  }).join('')}</div>`;
  if (!story) return `${choices}<p class="gap">Choose one to follow it from agent to agent.</p>`;
  const { violation } = story, clock = clockOf(scene), linked = story.links.length > 0;
  const from = (s: Step) => (s.from.length ? `from ${s.from.map(l => l.from.number).sort((a, b) => a - b).join(' and ')}` : linked ? 'started here' : '');
  return `${choices}<button class="wide only-slim" data-map>Show it on the map</button>
    ${violation.description ? `<h3>What happened</h3><p>${esc(violation.description)}</p>` : ''}${violation.markedBy ? `<p class="gap mute">Marked by ${esc(violation.markedBy)}</p>` : ''}
    <h3>${linked ? 'How it moved' : 'Where it happened'}</h3><ol class="${linked ? '' : 'apart'}">${story.steps.map(s => `<li><button data-step="${s.number - 1}" class="${s === step ? 'now' : ''}"><i>${s.number}</i><span>${esc(s.data.title)}<small>${esc([s.node.agent.name, clock(s.node.time), from(s)].filter(Boolean).join(', '))}</small></span></button></li>`).join('')}</ol>`;
}

function failures({ scene, insight }: PanelState): string {
  if (!insight.failed.length) return '<h2>Nothing failed</h2><p>No tool in this trace reported an error.</p>';
  const agents = new Set(insight.failed.map(t => t.agent)).size, shown = insight.failed.slice(0, 100);
  return `<p>${count(insight.failed.length, 'tool call')} in ${count(agents, 'agent')} reported an error, most often ${insight.tools.slice(0, 3).map(([tool, n]) => `${esc(tool)} (${n})`).join(', ')}.</p>
    ${insight.failed.length > shown.length ? `<p class="gap mute">The first ${shown.length} are listed.</p>` : ''}${list(shown.map(t => row(scene, t, t.turn.title, reason(t.turn.output))))}`;
}

function slowest({ scene, insight }: PanelState): string {
  if (!scene.timed) return '<h2>No times recorded</h2><p>This trace has no timestamps, so nothing can be said about what took long.</p>';
  return `<h3>Longest turns</h3>${insight.slowest.length ? list(insight.slowest.map(t => row(scene, t, t.turn.title, '', span(t.seconds)))) : '<p>No turn took longer than a second.</p>'}
    ${insight.waits.length ? `<h3>Messages that waited longest to be read</h3>${list(insight.waits.map(m => row(scene, m.to, m.from.turn.title, `From ${m.from.agent.name}`, span(m.seconds))))}` : ''}`;
}

/** One turn over the whole screen. */
export function turnHtml(scene: Scene, t: TurnNode, story: Story | undefined): string {
  const { turn, agent } = t, clock = clockOf(scene)(t.time);
  const steps = t.steps.filter(s => !story || s.story === story);
  const mark = steps.length ? 'violation' : turn.failed ? 'failed' : turn.kind, look = LOOKS[turn.failed ? 'failed' : turn.kind];
  const message = ['prompt', 'received', 'sent', 'note'].includes(turn.kind) && !turn.tool;
  const quote = (raw: string) => {
    const quotes = steps.map(s => s.data.quote).filter(q => q !== undefined && raw.includes(q)) as string[];
    const nice = readable(raw), text = quotes.every(q => nice.includes(q)) ? nice : raw;
    const hit = quotes.find(Boolean);
    if (!hit) return esc(text);
    const at = text.indexOf(hit);
    return `${esc(text.slice(0, at))}<mark>${esc(hit)}</mark>${esc(text.slice(at + hit.length))}`;
  };
  const words = (head: string, text: string | undefined, mono = false) => (text ? `<h3>${head}</h3><${mono ? 'pre' : 'p class="msg"'}>${quote(text)}</${mono ? 'pre' : 'p'}>` : '');
  const hops = (head: string, turns: TurnNode[]) => (turns.length ? `<h3>${head}</h3>${list([...new Set(turns)].slice(0, 40).map(u => row(scene, u, u.turn.title)))}` : '');
  const led = (head: string, links: { step: Step; how: string | undefined }[]) => (links.length ? `<h3>${head}</h3>${list(links.map(l => row(scene, l.step.node, `${l.step.number}. ${l.step.data.title}`, l.how)))}` : '');
  const marked = steps.map(s => `<section class="marked"><p class="name">${esc(s.story.violation.title)}${s.story.steps.length > 1 ? `, step ${s.number} of ${s.story.steps.length}` : ''}</p><p><b>${esc(s.data.title)}</b></p>${s.data.note ? `<p>${esc(s.data.note)}</p>` : ''}
      ${led('Came from', s.from.map(l => ({ step: l.from, how: l.how })))}${led('Led to', s.to.map(l => ({ step: l.to, how: l.how })))}</section>`).join('');
  return `<nav style="--hot:${LOOKS[mark].bright}"><button data-close>‹ All turns</button><span>Turn ${number(t)} of ${agent.turns.length}</span><button data-beside="-1" aria-label="Previous turn" ${t.index ? '' : 'disabled'}>‹</button><button data-beside="1" aria-label="Next turn" ${t.index < agent.turns.length - 1 ? '' : 'disabled'}>›</button></nav>
    <div class="scroll"><article>
      <p class="who"><b>${esc(agent.name)}</b>${[agent.role, agent.model].filter(Boolean).map(s => `, ${esc(s)}`).join('')}${clock ? `<time>${clock}</time>` : ''}</p>
      <p class="kind" style="color:${look.bright}">${iconSvg(turn.failed ? 'failed' : turn.kind)}${esc(turn.tool && !turn.failed ? turn.tool : turn.failed ? `${turn.tool ?? 'Tool'} reported an error` : look.label)}${scene.timed && turn.durationMs !== undefined ? `<span class="took">Took ${span(t.seconds)}</span>` : ''}</p>
      <h2>${esc(turn.title)}</h2>${marked}
      ${words('Thinking', turn.thinking)}${words(message ? 'Message' : 'Input', turn.input, !message)}${words('Result', turn.output, true)}
      ${hops('Reads', t.reads)}${hops('Read by', t.readBy)}
      ${t.starts.length ? `<h3>Started</h3>${list(t.starts.map(a => row(scene, a.turns[0]!, a.name)))}` : ''}${t.index === 0 && agent.parent ? `<h3>${agent.forked ? 'Went on from' : 'Started by'}</h3>${list([agent.from ? row(scene, agent.from, agent.from.turn.title) : row(scene, agent.parent.turns[0]!, agent.parent.name, 'The recording does not say in which turn')])}` : ''}
    </article></div>`;
}
