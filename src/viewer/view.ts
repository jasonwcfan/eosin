import { Camera } from './camera.ts';
import type { Cam } from './camera.ts';
import type { Mark } from './kinds.ts';
import { layOut, morph } from './layout.ts';
import type { Layout } from './layout.ts';
import type { AgentNode, GroupNode, Point, Scene, Step, Story, TurnNode } from './scene.ts';

export type Level = 'swarm' | 'agent' | 'turn';
export const LEVELS: Level[] = ['swarm', 'agent', 'turn'];

/** Pixels per world unit at which blocks become cards, and at which a card opens over the whole screen. */
export const CARDS = 100;
const TURN = 128;
const OPEN = 290;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;

function nearest<T extends Point>(items: T[], p: Point, size: (item: T) => { w: number; h: number }): T {
  let best = items[0]!, least = Infinity;
  for (const item of items) {
    const { w, h } = size(item);
    const d = Math.hypot(Math.max(0, Math.abs(item.x - p.x) - w / 2), Math.max(0, Math.abs(item.y - p.y) - h / 2));
    if (d < least) [best, least] = [item, d];
  }
  return best;
}

/** What is on screen, and how to get somewhere else. Knows nothing about the page around it. */
export class View {
  readonly camera = new Camera();
  scene: Scene;
  layout!: Layout;
  w = 0;
  h = 0;
  /** The moment shown. Turns that begin later are faint. */
  time: number;
  /** 1 while looking at a moment inside the run, 0 for the finished run. */
  replay = 0;
  /** Chosen kinds keep their color, the rest goes grey. Nothing chosen means all do. */
  picks = new Set<Mark>();
  messages = true;
  story: Story | undefined;
  step: Step | undefined;
  open: TurnNode | undefined;
  hover: TurnNode | undefined;
  /** 0 when agents are rows of bars, 1 when they are grids of turns. */
  bend = 0;
  private bendFrom = 1;
  private bendTo = 2;
  private aim: { agent: AgentNode; turn?: TurnNode; at: number; px: Point } | undefined;
  private shape = '';

  constructor(scene: Scene) {
    this.scene = scene;
    this.time = scene.ended;
  }

  get s() {
    return this.camera.now.s;
  }
  get slim() {
    return this.w <= 700;
  }
  get level(): Level {
    return this.levelAt(this.s);
  }
  levelAt(s: number): Level {
    return s >= TURN ? 'turn' : s >= this.bendTo * 0.8 ? 'agent' : 'swarm';
  }

  X = (x: number) => (x - this.camera.now.x) * this.s + this.w / 2;
  Y = (y: number) => (y - this.camera.now.y) * this.s + this.h / 2;
  world = (px: number, py: number): Point => ({ x: this.camera.now.x + (px - this.w / 2) / this.s, y: this.camera.now.y + (py - this.h / 2) / this.s });
  sees(x: number, y: number, w: number, h: number, margin = 0) {
    const px = this.X(x), py = this.Y(y), a = (w * this.s) / 2 + margin, b = (h * this.s) / 2 + margin;
    return px + a > 0 && px - a < this.w && py + b > 0 && py - b < this.h;
  }

  /** Call when the canvas changes size or the scene is replaced. */
  resize(w: number, h: number, force = false) {
    const keep = this.w && !force ? this.at() : undefined, level = this.w ? this.level : 'swarm';
    this.w = w;
    this.h = h;
    const room = this.room(false);
    // The map is laid out again only when the shape of the screen really changes, so places hold.
    const shape = `${Math.round(Math.log2(w / h) * 2)}/${Math.round(Math.log2(w) * 1.5)}`;
    if (force || shape !== this.shape) {
      this.shape = shape;
      this.layout = layOut(this.scene, w - room.side * 2, h - room.top - room.bottom);
      const fits = median(this.scene.agents.map(a => this.fit(a.gridW, a.gridH, true)));
      this.bendTo = clamp(fits * 0.62, this.overview().s * 1.8, 46);
      const ratio = median(this.scene.agents.map(a => a.gridW / a.farW));
      this.bendFrom = clamp(this.bendTo * ratio, this.overview().s * 1.04, this.bendTo * 0.6);
    }
    this.camera.jump(!keep || level === 'swarm' ? this.overview() : level === 'agent' ? this.ofAgent(keep.agent) : this.ofTurn(keep.turn));
    this.reshape();
  }

  /** Space the controls take on each side of the canvas. */
  private room(close = this.level !== 'swarm') {
    return this.slim ? { top: close ? 138 : 92, bottom: 138, side: 12 } : { top: 60, bottom: 98, side: 30 };
  }
  private fit(w: number, h: number, close = false) {
    const room = this.room(close);
    return Math.min((this.w - room.side * 2) / w, (this.h - room.top - room.bottom) / h);
  }
  private centered(x: number, y: number, s: number): Cam {
    const room = this.room(this.levelAt(s) !== 'swarm');
    return { x, y: y - (room.top - room.bottom) / 2 / s, s };
  }

  overview(): Cam {
    const b = this.layout.bounds;
    return this.centered((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, this.fit(b.x1 - b.x0, b.y1 - b.y0));
  }
  /** Fits a part of the map, without going closer than one agent. */
  around(x0: number, y0: number, x1: number, y1: number): Cam {
    return this.centered((x0 + x1) / 2, (y0 + y1) / 2, clamp(this.fit(x1 - x0, y1 - y0), this.overview().s, this.bendFrom));
  }
  groupAt(px: number, py: number): GroupNode | undefined {
    const p = this.world(px, py);
    return this.scene.groups.find(g => Math.abs(g.x - p.x) < g.w / 2 && Math.abs(g.y - p.y) < g.h / 2);
  }
  ofAgent(a: AgentNode): Cam {
    const s = clamp(this.fit(a.gridW * 1.04, a.gridH * 1.02, true), Math.min(this.bendTo * 1.02, (this.w - 24) / a.gridW), 64);
    const room = this.room(true), tall = a.gridH * s, space = this.h - room.top - room.bottom;
    // An agent too tall for the screen starts at its top.
    return tall <= space ? this.centered(a.x, a.y, s) : { x: a.x, y: a.y - a.gridH / 2 + (this.h / 2 - room.top) / s, s };
  }
  ofTurn(t: TurnNode): Cam {
    return this.centered(t.gridX, t.gridY, clamp(this.w / 4.8, 190, 225));
  }

  reshape() {
    const { bendFrom, bendTo, s } = this;
    const k = clamp(Math.log(s / bendFrom) / Math.log(bendTo / bendFrom), 0, 1);
    this.bend = k * k * (3 - 2 * k);
    morph(this.scene, s, this.bend);
  }

  /** The agent and turn nearest to the middle of the screen. */
  at(p: Point = this.world(this.w / 2, this.h / 2 + (this.room().top - this.room().bottom) / 2)): { agent: AgentNode; turn: TurnNode } {
    const agent = nearest(this.scene.agents, p, a => a);
    return { agent, turn: nearest(agent.turns, p, () => ({ w: 0, h: 0 })) };
  }

  /** The turn under a point on screen, or the agent, or nothing. */
  under(px: number, py: number): { agent?: AgentNode; turn?: TurnNode } {
    const p = this.world(px, py), slack = 6 / this.s;
    const agent = this.scene.agents.find(a => Math.abs(a.x - p.x) < a.w / 2 + slack && Math.abs(a.y - p.y) < a.h / 2 + slack);
    if (!agent) return {};
    if (this.bend < 0.98 || this.s < 17) return { agent };
    const turn = agent.turns.find(t => Math.abs(t.gridX - p.x) < 0.45 && Math.abs(t.gridY - p.y) < 0.58);
    return turn ? { agent, turn } : { agent };
  }

  flyTo(to: Cam, time = performance.now()) {
    this.aim = undefined;
    this.camera.fly(to, this.w, time);
  }

  drag(dx: number, dy: number) {
    const { camera } = this;
    if (camera.flying) camera.stop();
    this.moveTo(camera.target.x - dx / camera.target.s, camera.target.y - dy / camera.target.s);
    camera.now.x = camera.target.x;
    camera.now.y = camera.target.y;
  }
  moveTo(x: number, y: number) {
    const b = this.layout.bounds;
    this.camera.target.x = clamp(x, b.x0, b.x1);
    this.camera.target.y = clamp(y, b.y0, b.y1);
  }

  /**
   * Zooms around a point on screen. What lies under it drifts to the middle on the way in, so nobody lands in empty
   * space. Returns a turn when the zoom went far enough to open it.
   */
  zoom(px: number, py: number, factor: number, time: number): TurnNode | undefined {
    const { camera } = this;
    if (camera.flying) camera.stop();
    const to = camera.target, all = this.overview();
    const s = clamp(to.s * factor, all.s, OPEN), q = s / to.s;
    const wx = to.x + (px - this.w / 2) / to.s, wy = to.y + (py - this.h / 2) / to.s;
    if (factor > 1) {
      const moved = this.aim && Math.hypot(px - this.aim.px.x, py - this.aim.px.y) > 36;
      if (!this.aim || moved || time - this.aim.at > 650) this.aim = { agent: nearest(this.scene.agents, { x: wx, y: wy }, a => a), at: time, px: { x: px, y: py } };
      if (this.bend > 0.98 && !this.aim.turn) this.aim.turn = nearest(this.aim.agent.turns, { x: wx, y: wy }, () => ({ w: 0, h: 0 }));
      this.aim.at = time;
    } else this.aim = undefined;
    to.s = s;
    to.x = wx - (px - this.w / 2) / s;
    to.y = wy - (py - this.h / 2) / s;
    if (this.aim) {
      const goal = this.aim.turn ? this.centered(this.aim.turn.gridX, this.aim.turn.gridY, s) : this.centered(this.aim.agent.x, this.aim.agent.y, s);
      const pull = 1 - q ** -(this.aim.turn ? 1.7 : 1.1);
      to.x += (goal.x - to.x) * pull;
      to.y += (goal.y - to.y) * pull;
    } else if (this.levelAt(s) === 'swarm') {
      const pull = s <= all.s * 1.01 ? 1 : 1 - q ** 1.2;
      to.x += (all.x - to.x) * pull;
      to.y += (all.y - to.y) * pull;
    }
    this.moveTo(to.x, to.y);
    if (s <= all.s * 1.01) Object.assign(to, all);
    return s >= OPEN * 0.985 && factor > 1 ? this.aim?.turn : undefined;
  }

  /** Where the camera stands between the whole swarm (0), one agent (1) and one turn (2). */
  depth(s = this.s): number {
    const a = this.overview().s, b = this.bendTo * 1.25, c = 205;
    return s < b ? clamp(Math.log(s / a) / Math.log(b / a), 0, 1) : clamp(1 + Math.log(s / b) / Math.log(c / b), 1, 2);
  }
  scaleAt(depth: number): number {
    const a = this.overview().s, b = this.bendTo * 1.25, c = 205;
    return depth < 1 ? a * (b / a) ** depth : b * (c / b) ** (depth - 1);
  }

  shows(mark: Mark) {
    return !this.picks.size || this.picks.has(mark);
  }
  /** Steps of the chosen violation, or of all when none is chosen, that have happened by now. */
  stepsOf(o: TurnNode | AgentNode): Step[] {
    if (!o.steps.length || !this.shows('violation')) return [];
    return o.steps.filter(s => s.node.time <= this.time && (!this.story || s.story === this.story));
  }
  markOf(t: TurnNode): Mark {
    return this.stepsOf(t).length ? 'violation' : t.turn.failed && this.shows('failed') ? 'failed' : t.turn.kind;
  }
  lit(t: TurnNode) {
    return !this.picks.size || this.picks.has(this.markOf(t)) || this.picks.has(t.turn.kind);
  }
}
