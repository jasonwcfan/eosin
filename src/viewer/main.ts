import { parseTrace, TraceError } from '../check.ts';
import { sampleTrace } from '../sample.ts';
import type { SwarmTrace } from '../trace.ts';
import { drawMini, drawTimeline, Painter } from './draw.ts';
import { clockOf, esc, number } from './format.ts';
import { busyness, type Found, insightOf, search } from './insight.ts';
import type { Insight } from './insight.ts';
import { iconSvg, LOOKS, MARKS } from './kinds.ts';
import type { Mark } from './kinds.ts';
import { byKey, panelHtml, TABS, turnHtml } from './pages.ts';
import type { Tab } from './pages.ts';
import { buildScene } from './scene.ts';
import type { AgentNode, Scene, Step, TurnNode } from './scene.ts';
import { CARDS, LEVELS, View } from './view.ts';
import type { Level } from './view.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const map = $<HTMLCanvasElement>('map'), mini = $<HTMLCanvasElement>('mini'), marks = $<HTMLCanvasElement>('marks');
const slider = $<HTMLInputElement>('time'), page = $('turn'), panel = $('panel');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const REPLAY_MS = 32_000;

let view: View, painter: Painter, insight: Insight, busy: number[], clock: (t: number) => string;
let tab: Tab = 'violations';
let found: Found | undefined;
/** A page can offer several traces to choose from, as the public demo does. One without `src` is the built-in sample. */
const examples = JSON.parse(document.getElementById('examples')?.textContent ?? '[]') as { id: string; title: string; src?: string }[];
let playing = false, dirty = true, shown = '', counts = '';
let begins: number[], turnTimes: number[], messageTimes: number[];

/* Opening a trace */

function use(trace: SwarmTrace, keep = false) {
  const scene = buildScene(trace), old = keep ? { at: view.at(), level: view.level, story: view.story?.violation.id, now: view.time >= view.scene.ended, time: view.time, open: view.open } : undefined;
  insight = insightOf(scene);
  busy = busyness(scene);
  clock = clockOf(scene);
  const sorted = (times: number[]) => times.sort((a, b) => a - b);
  begins = sorted(scene.agents.map(a => a.began));
  turnTimes = sorted(scene.turns.map(t => t.time));
  messageTimes = sorted(scene.messages.map(m => m.time));
  const same = (t: TurnNode): TurnNode | undefined => scene.agents.find(a => a.id === t.agent.id)?.turns[t.index];
  if (!old) {
    view = new View(scene);
    painter = new Painter(map, view);
    tab = scene.stories.length ? 'violations' : insight.failed.length ? 'failures' : 'slowest';
    found = undefined;
    playing = false;
    if (!page.hidden) page.hidden = true;
  } else {
    view.scene = scene;
    view.time = old.now ? scene.ended : old.time;
    view.hover = undefined;
    painter.peek = undefined;
    view.story = scene.stories.find(s => s.violation.id === old.story);
    view.step = undefined;
    found &&= search(scene, found.words);
  }
  view.resize(map.offsetWidth, map.offsetHeight, true);
  if (old && old.level !== 'swarm') {
    const turn = same(old.at.turn);
    if (turn) view.camera.jump(old.level === 'agent' ? view.ofAgent(turn.agent) : view.ofTurn(turn));
  }
  if (old?.open) {
    view.open = same(old.open);
    if (view.open) page.innerHTML = turnHtml(scene, view.open, view.story);
  }
  document.title = `${scene.title} · Eosin`;
  if (!examples.length) $('title').textContent = scene.title;
  $('names').innerHTML = [...new Set([...scene.groups.map(g => g.name), ...scene.agents.map(a => a.name)])].filter(Boolean).slice(0, 3000).map(n => `<option value="${esc(n)}">`).join('');
  for (const [id, n] of [['agents', scene.agents.length], ['turns', scene.turns.length], ['messages', scene.messages.length]] as const) document.querySelector<HTMLElement>(`[data-n=${id}]`)!.style.minWidth = `${n.toLocaleString('en-US').length}ch`;
  $('play').hidden = $('track').hidden = scene.turns.length < 2;
  drawKey();
  drawPanel();
  syncTime();
  dirty = true;
}

function notice(text: string) {
  $('notice').textContent = text;
  $('notice').hidden = !text;
}

async function openFile(file: File) {
  try {
    use(parseTrace(JSON.parse(await file.text())));
    notice('');
  } catch (e) {
    notice(e instanceof TraceError ? e.message : `${file.name} is not a swarm trace. Turn a recording into one with: eosin build <file>`);
  }
}

/** A page made by `eosin export` holds its trace. One served by `eosin open` fetches it. Any other shows the sample. */
async function start() {
  const inside = document.getElementById('trace');
  if (inside) return use(JSON.parse(inside.textContent!) as SwarmTrace);
  if (examples.length) return startExamples();
  if (!document.querySelector('meta[name=eosin-served]')) return use(sampleTrace());
  const fetchTrace = async () => (await (await fetch('trace.json', { cache: 'no-store' })).json()) as SwarmTrace;
  use(await fetchTrace());
  const events = new EventSource('events');
  events.addEventListener('live', () => document.body.classList.add('live'));
  events.addEventListener('trace', async () => use(await fetchTrace(), true));
  events.addEventListener('problem', e => notice((e as MessageEvent<string>).data));
}

async function startExamples() {
  document.body.classList.add('choices');
  const asked = new URLSearchParams(location.search).get('example');
  $('title').innerHTML = `<select aria-label="Example">${examples.map(x => `<option value="${esc(x.id)}">${esc(x.title)}</option>`).join('')}</select>`;
  const choice = $('title').querySelector('select')!;
  const show = async () => {
    const { src } = examples.find(x => x.id === choice.value)!;
    try {
      if (src) notice('Loading the run…');
      const trace = src ? ((await (await fetch(src)).json()) as SwarmTrace) : sampleTrace();
      if (examples.find(x => x.id === choice.value)!.src !== src) return;
      use(trace);
      notice('');
    } catch {
      notice('This example could not be loaded. Check your connection and choose it again.');
      if (!view) use(sampleTrace());
    }
  };
  choice.value = examples.some(x => x.id === asked) ? asked! : examples[0]!.id;
  choice.onchange = () => {
    history.replaceState(null, '', `?example=${encodeURIComponent(choice.value)}`);
    choice.blur();
    $<HTMLInputElement>('words').value = '';
    void show();
  };
  await show();
}

/* Going places */

const go = (to: ReturnType<View['overview']>) => {
  $('hint').classList.add('gone');
  view.flyTo(to);
  dirty = true;
};
const goAgent = (a: AgentNode) => go(view.ofAgent(a));
const goTurn = (t: TurnNode) => go(view.ofTurn(t));

function goLevel(level: Level) {
  const step = view.level === 'swarm' ? (view.step ?? view.story?.steps[0]) : undefined;
  const { agent, turn } = step ? { agent: step.node.agent, turn: step.node } : view.at();
  if (level === 'swarm') go(view.overview());
  else if (level === 'agent') goAgent(agent);
  else goTurn(turn);
}
function goStep(step: Step) {
  const again = view.step === step && view.level === 'turn' && !view.camera.flying;
  view.step = step;
  if (view.time < step.node.time) setTime(view.scene.ended);
  if (again) openTurn(step.node);
  else goTurn(step.node);
  panel.classList.remove('open');
  drawPanel();
}
function chooseStory(index: number) {
  const story = view.scene.stories[index]!;
  view.story = view.story === story ? undefined : story;
  view.step = undefined;
  setTime(view.scene.ended);
  if (view.story) {
    const nodes = view.story.steps.map(s => s.node.agent), xs = nodes.flatMap(a => [a.x - a.farW, a.x + a.farW]), ys = nodes.flatMap(a => [a.y - a.farH * 1.5, a.y + a.farH * 1.5]);
    go(view.around(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)));
  } else go(view.overview());
  drawPanel();
}

/* One turn over the whole screen */

const FULL = 'inset(0px 0px 0px 0px)';
function cardInset(t: TurnNode) {
  const box = map.getBoundingClientRect(), w = view.s * 0.8, h = view.s * 0.92, x = box.left + view.X(t.x), y = box.top + view.Y(t.y);
  const px = (v: number) => `${Math.max(0, v).toFixed(1)}px`;
  return `inset(${px(y - h / 2)} ${px(innerWidth - x - w / 2)} ${px(innerHeight - y - h / 2)} ${px(x - w / 2)})`;
}
const behind = (off: boolean) => document.querySelectorAll<HTMLElement>('header,main,footer').forEach(e => (e.inert = off));

function openTurn(t: TurnNode) {
  const first = !view.open;
  view.open = t;
  view.step = t.steps.find(s => s.story === view.story) ?? view.step;
  page.innerHTML = turnHtml(view.scene, t, view.story);
  page.querySelector('mark')?.scrollIntoView({ block: 'center' });
  try {
    history.replaceState(null, '', `#${encodeURIComponent(t.agent.id)}/${number(t)}`);
  } catch {
    // Some embedded pages may not change their address.
  }
  drawPanel();
  if (!first) return;
  behind(true);
  page.hidden = false;
  page.getAnimations().forEach(a => a.cancel());
  page.focus({ preventScroll: true });
  if (!still.matches) page.animate([{ clipPath: cardInset(t) }, { clipPath: FULL }], { duration: 320, easing: 'cubic-bezier(.22,.8,.2,1)' });
}
function closeTurn() {
  const t = view.open;
  if (!t) return;
  view.open = undefined;
  view.camera.jump(view.ofTurn(t));
  view.reshape();
  dirty = true;
  behind(false);
  map.focus({ preventScroll: true });
  const done = () => {
    if (!view.open) page.hidden = true;
  };
  if (still.matches) return done();
  page.animate([{ clipPath: FULL, opacity: 1 }, { clipPath: cardInset(t), opacity: 1, offset: 0.75 }, { clipPath: cardInset(t), opacity: 0 }], { duration: 340, easing: 'cubic-bezier(.3,.7,.2,1)' }).onfinish = done;
}
const beside = (by: number) => {
  const next = view.open?.agent.turns[view.open.index + by];
  if (next) openTurn(next);
};

/* Time */

function setTime(t: number) {
  view.time = Math.max(view.scene.began, Math.min(view.scene.ended, t));
  syncTime();
  dirty = true;
}
const upTo = (times: number[]) => {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (times[m]! <= view.time) lo = m + 1;
    else hi = m;
  }
  return lo;
};
function syncTime() {
  const { began, ended } = view.scene;
  slider.value = String(Math.round(((view.time - began) / (ended - began)) * 1000));
  $('clock').textContent = clock(Math.min(view.time, ended - 1000));
  slider.setAttribute('aria-valuetext', $('clock').textContent!);
  for (const [id, times] of [['agents', begins], ['turns', turnTimes], ['messages', messageTimes]] as const) document.querySelector(`[data-n=${id}]`)!.textContent = upTo(times).toLocaleString('en-US');
  drawTimeline(marks, view, busy);
}
function play(on = !playing) {
  playing = on;
  if (on && view.time >= view.scene.ended) setTime(view.scene.began);
  $('play').textContent = on ? 'Pause' : 'Replay';
  dirty = true;
}

/* The parts around the map */

function drawKey() {
  const has = new Set<Mark>(view.scene.turns.map(t => t.turn.kind));
  if (insight.failed.length) has.add('failed');
  if (view.scene.stories.length) has.add('violation');
  const key = $('key');
  key.classList.toggle('some', view.picks.size > 0);
  key.innerHTML = MARKS.filter(m => has.has(m)).map(m => `<button data-mark="${m}" aria-pressed="${view.picks.has(m)}">${iconSvg(m)}${LOOKS[m].label}</button>`).join('') + (view.picks.size ? '<button class="all">Show all</button>' : '');
}
function drawPanel() {
  const html = panelHtml({ scene: view.scene, insight, tab, story: view.story, step: view.step, found });
  if (html === shown) return;
  shown = html;
  const top = panel.scrollTop;
  panel.innerHTML = html;
  panel.scrollTop = top;
}
function drawRail() {
  const at = view.level, depth = view.depth(), place = view.level === 'swarm' ? undefined : view.at();
  $('rail').style.setProperty('--at', depth.toFixed(3));
  const now = place ? [place.agent.group.name, place.agent.name, at === 'turn' ? number(place.turn) : ''].join('|') : '';
  const sign = `${at}|${now}`;
  if (sign === counts) return;
  counts = sign;
  document.querySelectorAll<HTMLElement>('[data-level]').forEach(b => b.classList.toggle('on', b.dataset.level === at));
  document.body.classList.toggle('path', !!place);
  if (place) $('path').innerHTML = `<button data-level="swarm">All agents</button>›<button data-level="agent">${esc(place.agent.name)}</button>${at === 'turn' ? `›<button data-level="turn">Turn ${number(place.turn)}</button>` : ''}`;
}

let miniToWorld: ReturnType<typeof drawMini>;
let last = performance.now();
function tick(time: number) {
  const dt = Math.min(64, time - last);
  last = time;
  if (view.camera.tick(time, dt)) dirty = true;
  if (playing) {
    setTime(view.time + ((view.scene.ended - view.scene.began) * dt) / REPLAY_MS);
    if (view.time >= view.scene.ended) play(false);
  }
  const inside = view.time < view.scene.ended ? 1 : 0;
  if (view.replay !== inside) {
    view.replay = Math.abs(view.replay - inside) < 0.02 ? inside : view.replay + (inside - view.replay) * Math.min(1, dt / 140);
    dirty = true;
  }
  const want = view.hover && view.s < 165 && !view.camera.flying && !view.open ? view.hover : undefined;
  const peek = painter.peek;
  if (want && (!peek || peek.turn !== want)) painter.peek = { turn: want, k: peek ? 0.55 : 0 };
  else if (peek) {
    const k = want ? Math.min(1, peek.k + dt / 170) : peek.k - dt / 120;
    if (k !== peek.k) dirty = true;
    painter.peek = k > 0 ? { turn: peek.turn, k } : undefined;
  }
  if (painter.peek && painter.peek.k < 1) dirty = true;
  if (dirty && !view.open) {
    dirty = false;
    const visible = painter.draw();
    miniToWorld = drawMini(mini, view);
    drawRail();
    $('lost').hidden = visible > 0 || view.camera.flying;
  }
  requestAnimationFrame(tick);
}

/* Pointer, wheel, touch and keys */

const spot = (e: MouseEvent) => {
  const box = map.getBoundingClientRect();
  return { x: e.clientX - box.left, y: e.clientY - box.top };
};
const hitAt = (x: number, y: number) => painter.hits.findLast(h => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h);
const pointers = new Map<number, { x: number; y: number }>();
let moved = 0, pinch = 0;

map.addEventListener('pointerdown', e => {
  map.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, spot(e));
  if (pointers.size === 1) moved = 0;
  else pinch = spread();
  view.hover = undefined;
  $('notice').hidden = true;
});
const spread = () => {
  const [a, b] = [...pointers.values()];
  return Math.hypot(a!.x - b!.x, a!.y - b!.y);
};
map.addEventListener('pointermove', e => {
  const p = spot(e), was = pointers.get(e.pointerId);
  painter.pointer = e.pointerType === 'mouse' ? p : { x: -999, y: -999 };
  dirty = true;
  if (!was) {
    if (e.pointerType !== 'mouse') return;
    const hit = hitAt(p.x, p.y), { agent, turn } = hit ? {} as ReturnType<View['under']> : view.under(p.x, p.y);
    view.hover = view.bend > 0.98 ? turn : undefined;
    map.classList.toggle('hot', !!(hit || agent));
    return;
  }
  pointers.set(e.pointerId, p);
  if (pointers.size === 2) {
    const now = spread(), [a, b] = [...pointers.values()];
    moved = 99;
    view.drag((p.x - was.x) / 2, (p.y - was.y) / 2);
    zoomBy((a!.x + b!.x) / 2, (a!.y + b!.y) / 2, (now / pinch) ** 1.25);
    pinch = now;
    return;
  }
  moved += Math.hypot(p.x - was.x, p.y - was.y);
  if (moved < 5) return;
  map.classList.add('drag');
  view.drag(p.x - was.x, p.y - was.y);
});
const release = (e: PointerEvent) => {
  const single = pointers.size === 1 && pointers.has(e.pointerId);
  pointers.delete(e.pointerId);
  map.classList.remove('drag');
  if (e.type === 'pointerup' && single && moved < 5) click(spot(e));
};
map.addEventListener('pointerup', release);
map.addEventListener('pointercancel', release);
map.addEventListener('pointerleave', () => {
  view.hover = undefined;
  painter.pointer = { x: -999, y: -999 };
  dirty = true;
});

function click({ x, y }: { x: number; y: number }) {
  const hit = hitAt(x, y);
  if (hit?.step) return goStep(hit.step);
  if (hit?.turn) return goTurn(hit.turn);
  const { agent, turn } = view.under(x, y);
  if (turn && view.s >= CARDS * 1.25) return openTurn(turn);
  if (turn && view.level !== 'swarm') return goTurn(turn);
  if (agent) return goAgent(agent);
  const group = view.level === 'swarm' && view.scene.groups.length > 1 ? view.groupAt(x, y) : undefined;
  if (group) go(view.around(group.x - group.w / 2, group.y - group.h / 2, group.x + group.w / 2, group.y + group.h / 2));
}

/** The rest of the gesture that opened or closed a turn does nothing. */
let deaf = 0;
function zoomBy(x: number, y: number, factor: number) {
  const time = performance.now();
  if (time - deaf < 260) {
    deaf = time;
    return;
  }
  $('hint').classList.add('gone');
  view.hover = undefined;
  const turn = view.zoom(x, y, factor, time);
  dirty = true;
  if (!turn) return;
  deaf = time;
  pointers.clear();
  openTurn(turn);
}
map.addEventListener('wheel', e => {
  e.preventDefault();
  const p = spot(e), step = e.deltaMode ? e.deltaY * 20 : e.deltaY;
  zoomBy(p.x, p.y, Math.exp(-Math.max(-90, Math.min(90, step)) * (e.ctrlKey ? 0.012 : 0.0026)));
}, { passive: false });

/** Zooming out of an open turn adds up until it closes. */
let away = 1;
const zoomOut = (factor: number) => {
  away = Math.min(1.05, away * factor);
  if (away > 0.82) return;
  away = 1;
  deaf = performance.now();
  closeTurn();
};
page.addEventListener('wheel', e => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  zoomOut(Math.exp(-e.deltaY * 0.012));
}, { passive: false });
let fingers = 0;
const gap = (e: TouchEvent) => Math.hypot(e.touches[0]!.clientX - e.touches[1]!.clientX, e.touches[0]!.clientY - e.touches[1]!.clientY);
page.addEventListener('touchstart', e => {
  away = 1;
  if (e.touches.length === 2) fingers = gap(e);
}, { passive: true });
page.addEventListener('touchmove', e => {
  if (e.touches.length !== 2) return;
  e.preventDefault();
  const now = gap(e);
  zoomOut(now / fingers);
  fingers = now;
}, { passive: false });

addEventListener('keydown', e => {
  if ((e.target instanceof HTMLInputElement && e.target !== slider) || e.target instanceof HTMLSelectElement) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const arrow = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (view.open) {
    if (e.key === 'Escape' || e.key === '-') closeTurn();
    else if (arrow) beside(arrow);
    return;
  }
  if (e.target === slider && arrow) return;
  const level = LEVELS.indexOf(view.level);
  if (e.key === '+' || e.key === '=') level < 2 ? goLevel(LEVELS[level + 1]!) : openTurn(view.at().turn);
  else if (e.key === '-' || e.key === 'Escape') {
    if (panel.classList.contains('open')) togglePanel(false);
    else goLevel(LEVELS[Math.max(0, level - 1)]!);
  } else if (e.key === '0') goLevel('swarm');
  else if (arrow && view.story) goStep(view.story.steps.at((view.story.steps.indexOf(view.step!) + arrow) % view.story.steps.length)!);
  else if (arrow && view.level === 'turn') {
    const { agent, turn } = view.at(), next = agent.turns[turn.index + arrow];
    if (next) goTurn(next);
  } else if (e.key === '/') $('words').focus();
  else if (e.key === 'm') $('messages').click();
  else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) play();
  else return;
  e.preventDefault();
});

/* Buttons */

function togglePanel(open = !panel.classList.contains('open')) {
  panel.classList.toggle('open', open);
  $('toggle').setAttribute('aria-expanded', String(open));
}
const within = (e: Event, selector: string) => (e.target as Element).closest<HTMLElement>(selector);

$('toggle').onclick = () => togglePanel();
$('play').onclick = () => play();
$('lost').onclick = () => goLevel('swarm');
slider.oninput = () => {
  play(false);
  const { began, ended } = view.scene;
  setTime(slider.value === '1000' ? ended : began + (Number(slider.value) / 1000) * (ended - began));
};
$('messages').onclick = () => {
  view.messages = !view.messages;
  $('messages').setAttribute('aria-checked', String(view.messages));
  dirty = true;
};
$('key').onclick = e => {
  const button = within(e, 'button'), mark = button?.dataset.mark as Mark | undefined;
  if (!button) return;
  if (!mark) view.picks.clear();
  else if (!view.picks.delete(mark)) view.picks.add(mark);
  drawKey();
  syncTime();
  dirty = true;
};
document.addEventListener('click', e => {
  const level = within(e, '[data-level]')?.dataset.level as Level | undefined;
  if (level) goLevel(level);
  const by = within(e, '[data-go]')?.dataset.go;
  if (by) {
    const next = LEVELS.indexOf(view.level) + Number(by);
    if (next > 2) openTurn(view.at().turn);
    else goLevel(LEVELS[Math.max(0, next)]!);
  }
});
panel.onclick = e => {
  const button = within(e, 'button');
  if (!button) return;
  const { dataset: d } = button;
  if (d.tab) {
    tab = TABS.find(t => t === d.tab)!;
    panel.scrollTop = 0;
    drawPanel();
  } else if (d.story) chooseStory(Number(d.story));
  else if (d.step) goStep(view.story!.steps[Number(d.step)]!);
  else if (d.turn) {
    goTurn(byKey(view.scene, d.turn)!);
    togglePanel(false);
  } else if (d.agent) {
    goAgent(view.scene.agents[Number(d.agent)]!);
    togglePanel(false);
  } else if ('map' in d) togglePanel(false);
  else if ('unfind' in d) {
    found = undefined;
    drawPanel();
  }
};
page.onclick = e => {
  const button = within(e, 'button');
  if (!button) return;
  const { dataset: d } = button;
  if ('close' in d) closeTurn();
  else if (d.beside) beside(Number(d.beside));
  else if (d.turn) openTurn(byKey(view.scene, d.turn)!);
};
// Not a form: a page shown in a sandboxed frame may not submit one.
const find = () => {
  const input = $<HTMLInputElement>('words'), words = input.value.trim(), lower = words.toLowerCase();
  if (!words) return input.focus();
  const { agents, groups } = view.scene;
  const agent = agents.find(a => a.name.toLowerCase() === lower || a.id === words), group = groups.find(g => g.name.toLowerCase() === lower);
  input.blur();
  if (agent || group) togglePanel(false);
  if (agent) return goAgent(agent);
  if (group) return go(view.around(group.x - group.w / 2, group.y - group.h / 2, group.x + group.w / 2, group.y + group.h / 2));
  found = search(view.scene, words);
  panel.scrollTop = 0;
  drawPanel();
  togglePanel(true);
};
$('go').onclick = find;
$('words').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.isComposing) find();
});
$('words').addEventListener('input', e => {
  // Picking a suggestion goes there at once.
  if ((e as InputEvent).inputType === 'insertReplacementText' || !('inputType' in e)) find();
});

const slide = (e: PointerEvent, box: HTMLElement) => {
  const r = box.getBoundingClientRect(), depth = Math.max(0, Math.min(2, ((e.clientX - r.left) / r.width) * 2));
  view.camera.stop();
  const all = view.overview(), { agent, turn } = view.at(), s = view.scaleAt(depth);
  view.camera.target = depth < 0.02 ? all : { x: depth > 1 ? turn.gridX : agent.x, y: depth > 1 ? turn.gridY : agent.y, s };
  dirty = true;
};
const meter = $('meter');
meter.onpointerdown = e => {
  meter.setPointerCapture(e.pointerId);
  slide(e, meter);
};
meter.onpointermove = e => {
  if (e.buttons) slide(e, meter);
};
const look = (e: PointerEvent) => {
  const r = mini.getBoundingClientRect(), p = miniToWorld?.(e.clientX - r.left, e.clientY - r.top);
  if (!p) return undefined;
  if (view.camera.flying) view.camera.stop();
  return p;
};
let pressed: { x: number; y: number; dragged: boolean } | undefined;
mini.onpointerdown = e => {
  mini.setPointerCapture(e.pointerId);
  pressed = { x: e.clientX, y: e.clientY, dragged: false };
};
mini.onpointermove = e => {
  if (!pressed) return;
  pressed.dragged ||= Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 4;
  if (!pressed.dragged) return;
  mini.classList.add('drag');
  const p = look(e);
  if (p) view.moveTo(p.x, p.y);
  dirty = true;
};
mini.onpointerup = e => {
  mini.classList.remove('drag');
  const p = pressed && !pressed.dragged ? look(e) : undefined;
  pressed = undefined;
  if (p) goAgent(view.at(p).agent);
};

$('file').onchange = e => {
  const input = e.target as HTMLInputElement, file = input.files?.[0];
  if (file) void openFile(file);
  input.value = '';
};
const stage = $('stage');
addEventListener('dragover', e => {
  e.preventDefault();
  stage.classList.add('drop');
});
addEventListener('dragleave', e => {
  if (!e.relatedTarget) stage.classList.remove('drop');
});
addEventListener('drop', e => {
  e.preventDefault();
  stage.classList.remove('drop');
  const file = e.dataTransfer?.files[0];
  if (file) void openFile(file);
});

await start();
await document.fonts.ready;
new ResizeObserver(() => {
  view.resize(map.offsetWidth, map.offsetHeight);
  syncTime();
  dirty = true;
}).observe(map);
requestAnimationFrame(tick);

const openLinked = () => {
  const [session, turn] = location.hash.slice(1).split('/').map(decodeURIComponent);
  const linked = (view!.scene as Scene).agents.find(a => a.id === session || a.name === session)?.turns[Number(turn) - 1];
  if (!linked) return;
  view!.camera.jump(view!.ofTurn(linked));
  openTurn(linked);
};
openLinked();
addEventListener('hashchange', openLinked);
