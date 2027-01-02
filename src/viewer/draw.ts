import { clockOf, count, number } from './format.ts';
import { DIM, EDGE, FACE, HAIR, INK, LEAF, LOOKS, MARKS, MINT, MUTE, PINK, SEA, SOFT } from './kinds.ts';
import type { Mark } from './kinds.ts';
import { rowEnds } from './layout.ts';
import type { AgentNode, GroupNode, Link, Point, Scene, Step, TurnNode } from './scene.ts';
import { CARDS } from './view.ts';
import type { View } from './view.ts';

const SANS = '"Space Grotesk",system-ui,sans-serif';
const MONO = '"IBM Plex Mono",ui-monospace,Menlo,monospace';
/** A cubic curve in world units: start, two handles, end. */
type Curve = [number, number, number, number, number, number, number, number];

const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

function split([x0, y0, x1, y1, x2, y2, x3, y3]: Curve, t: number): [Curve, Curve] {
  const m = (a: number, b: number) => a + (b - a) * t;
  const ax = m(x0, x1), ay = m(y0, y1), bx = m(x1, x2), by = m(y1, y2), cx = m(x2, x3), cy = m(y2, y3);
  const dx = m(ax, bx), dy = m(ay, by), ex = m(bx, cx), ey = m(by, cy), fx = m(dx, ex), fy = m(dy, ey);
  return [[x0, y0, ax, ay, dx, dy, fx, fy], [fx, fy, ex, ey, cx, cy, x3, y3]];
}
const along = (c: Curve, t: number): Point => {
  const q = split(c, t)[0];
  return { x: q[6], y: q[7] };
};
const arc = (p: Point, q: Point, side = 1): Curve => {
  const dx = q.x - p.x, dy = q.y - p.y, b = 0.2 * side;
  return [p.x, p.y, p.x + dx * 0.3 - dy * b, p.y + dy * 0.3 + dx * b, p.x + dx * 0.72 - dy * b * 0.8, p.y + dy * 0.72 + dx * b * 0.8, q.x, q.y];
};

export interface Hit {
  x: number;
  y: number;
  w: number;
  h: number;
  turn?: TurnNode;
  step?: Step;
}

/** Draws a view on a canvas. Holds no state about the trace, only what it needs to draw quickly. */
export class Painter {
  /** Labels on the canvas that can be clicked, newest last. */
  hits: Hit[] = [];
  pointer: Point = { x: -999, y: -999 };
  /** The turn whose card pops up under the pointer, and how far it has opened. */
  peek: { turn: TurnNode; k: number } | undefined;
  private g: CanvasRenderingContext2D;
  private canvas: HTMLCanvasElement;
  private v: View;
  private icons = Object.fromEntries(MARKS.map(m => [m, new Path2D(LOOKS[m].icon)])) as Record<Mark, Path2D>;
  private glow: HTMLCanvasElement;
  private clock!: (time: number) => string;
  private clockFor: Scene | undefined;
  private taken: [number, number, number, number][] = [];

  constructor(canvas: HTMLCanvasElement, view: View) {
    this.canvas = canvas;
    this.v = view;
    this.g = canvas.getContext('2d')!;
    this.glow = document.createElement('canvas');
    this.glow.width = this.glow.height = 128;
    const c = this.glow.getContext('2d')!, fill = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [at, alpha] of [[0, 0.62], [0.25, 0.3], [0.55, 0.1], [1, 0]] as const) fill.addColorStop(at, `rgba(255,63,116,${alpha})`);
    c.fillStyle = fill;
    c.fillRect(0, 0, 128, 128);
  }

  draw() {
    const { g, v } = this, ratio = Math.min(2, devicePixelRatio || 1);
    if (this.clockFor !== v.scene) {
      this.clock = clockOf(v.scene);
      this.clockFor = v.scene;
    }
    const w = Math.round(v.w * ratio), h = Math.round(v.h * ratio);
    if (this.canvas.width !== w || this.canvas.height !== h) Object.assign(this.canvas, { width: w, height: h });
    v.reshape();
    this.hits = [];
    this.taken = [];
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.globalAlpha = 1;
    g.fillStyle = SEA;
    g.fillRect(0, 0, v.w, v.h);
    this.grid();
    const visible = v.scene.agents.filter(a => v.sees(a.x, a.y, a.w, a.h, 30));
    this.ties(visible, false);
    for (const a of visible) this.agent(a);
    this.ties(visible, true);
    for (const a of visible) this.session(a);
    if (v.messages) this.messages();
    this.heat(visible);
    this.groupNames();
    if (v.story) this.trail();
    this.peekCard();
    g.globalAlpha = 1;
    return visible.length;
  }

  /* Small helpers */

  private font(px: number, weight = 500, family = SANS) {
    this.g.font = `${weight} ${px}px ${family}`;
  }
  private clip(s: string, w: number): string {
    const { g } = this;
    if (g.measureText(s).width <= w) return s;
    let a = 0, b = s.length;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (g.measureText(s.slice(0, m) + '…').width <= w) a = m;
      else b = m - 1;
    }
    return a > 1 ? s.slice(0, a).trimEnd() + '…' : '';
  }
  private wrap(text: string, w: number, most: number): string[] {
    const { g } = this, out: string[] = [];
    for (const para of text.split('\n')) {
      let line = '';
      for (let word of para.split(' ')) {
        if (out.length >= most) return out;
        while (g.measureText(word).width > w && word.length > 1) {
          let n = Math.max(1, Math.floor((word.length * w) / g.measureText(word).width));
          while (n > 1 && g.measureText(word.slice(0, n)).width > w) n--;
          if (line) out.push(line);
          line = '';
          out.push(word.slice(0, n));
          word = word.slice(n);
        }
        const next = line ? line + ' ' + word : word;
        if (line && g.measureText(next).width > w) {
          out.push(line);
          line = word;
        } else line = next;
      }
      out.push(line);
    }
    return out.slice(0, most);
  }
  private box(x: number, y: number, w: number, h: number, fill: string | null, stroke?: string | null, bar?: string | null, line = 1) {
    const { g } = this;
    g.beginPath();
    g.roundRect(x, y, w, h, Math.min(2, w / 2, h / 2));
    if (fill) {
      g.fillStyle = fill;
      g.fill();
    }
    if (stroke) {
      g.lineWidth = line;
      g.strokeStyle = stroke;
      g.stroke();
    }
    if (bar) {
      g.fillStyle = bar;
      g.fillRect(x, y, w, 2);
    }
  }
  private corners(x: number, y: number, w: number, h: number, n: number, color: string, line = 1.5) {
    const { g } = this;
    g.strokeStyle = color;
    g.lineWidth = line;
    g.beginPath();
    for (const [a, b, i, j] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]] as const) {
      g.moveTo(a + i * n, b);
      g.lineTo(a, b);
      g.lineTo(a, b + j * n);
    }
    g.stroke();
  }
  private icon(mark: Mark, x: number, y: number, size: number, color: string) {
    const { g } = this, q = size / 24;
    g.save();
    g.translate(x - size / 2, y - size / 2);
    g.scale(q, q);
    g.lineWidth = clamp(1.5 / q, 1.7, 2.4);
    g.lineCap = g.lineJoin = 'round';
    g.strokeStyle = color;
    g.stroke(this.icons[mark]);
    g.restore();
  }
  /** Adds a curve to the path, leaving out what is far off screen so a line can be a million pixels long. */
  private curve(c: Curve, depth = 0) {
    const { v, g } = this;
    const xs = [v.X(c[0]), v.X(c[2]), v.X(c[4]), v.X(c[6])] as const, ys = [v.Y(c[1]), v.Y(c[3]), v.Y(c[5]), v.Y(c[7])] as const;
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (x1 < -20 || x0 > v.w + 20 || y1 < -20 || y0 > v.h + 20) return;
    if (depth < 26 && (x1 - x0 > 3 * v.w + 500 || y1 - y0 > 3 * v.h + 500)) {
      const [a, b] = split(c, 0.5);
      this.curve(a, depth + 1);
      this.curve(b, depth + 1);
      return;
    }
    g.moveTo(xs[0], ys[0]);
    g.bezierCurveTo(xs[1], ys[1], xs[2], ys[2], xs[3], ys[3]);
  }
  private free(x: number, y: number, w: number, h: number) {
    return !this.taken.some(([a, b, c, d]) => x < a + c && x + w > a && y < b + d && y + h > b);
  }
  private tint(t: TurnNode) {
    return this.v.lit(t) ? LOOKS[this.v.markOf(t)].color : DIM;
  }

  /* The picture, from back to front */

  private grid() {
    const { g, v, pointer } = this, s = v.s;
    const pitch = 4 ** Math.ceil(Math.log(60 / s) / Math.log(4)), near = (pitch * s - 60) / 180;
    const from = v.world(0, 0), to = v.world(v.w, v.h);
    for (let i = Math.floor(from.x / pitch); i <= to.x / pitch; i++)
      for (let j = Math.floor(from.y / pitch); j <= to.y / pitch; j++) {
        const x = Math.round(v.X(i * pitch)), y = Math.round(v.Y(j * pitch));
        const k = Math.max(0, 1 - Math.hypot(x - pointer.x, y - pointer.y) / 190), big = i % 4 === 0 && j % 4 === 0;
        g.globalAlpha = Math.min(0.9, (big ? 0.3 : 0.3 * near + 0.06) + k * 0.5);
        g.fillStyle = k > 0.05 ? MINT : '#a2c2e6';
        if (big || near > 0.45) {
          g.fillRect(x - 3, y, 7, 1);
          g.fillRect(x, y - 3, 1, 7);
        } else g.fillRect(x, y, 1, 1);
      }
    g.globalAlpha = 1;
  }

  /** How strongly an agent shows during replay: faint before it starts, full while it works. */
  private life(a: AgentNode) {
    const { v } = this;
    if (!v.replay) return 1;
    const alive = v.time < a.began ? 0.16 : v.time > a.ended ? 0.72 : 1;
    return 1 - v.replay + v.replay * alive;
  }

  /** A soft curve from the turn that started an agent to that agent. The second pass shows its first stretch on the box it leaves. */
  private ties(visible: AgentNode[], over: boolean) {
    const { g, v } = this, s = v.s, off = !v.shows('subagent'), near = v.level === 'swarm' ? undefined : v.at().agent;
    const shown = new Set(visible);
    g.lineCap = 'round';
    for (const a of v.scene.agents) {
      const { parent, from } = a;
      if (!parent || a.began > v.time) continue;
      if (over && (!from || !shown.has(parent) || s < 3)) continue;
      // Without a known turn the curve comes out from under the box, so that it points at none.
      const start = !from ? { x: parent.x, y: parent.y } : { x: from.x, y: v.bend > 0.5 ? from.y + (s >= CARDS ? 0.46 : 0.56) : from.foot };
      const whole = arc(start, a, a.seed % 2 ? 1 : -1);
      let lo = 0, hi = 1;
      for (let i = 0; i < 12; i++) {
        const q = (lo + hi) / 2, p = along(whole, q);
        if (Math.abs(p.x - a.x) < a.w / 2 && Math.abs(p.y - a.y) < a.h / 2) hi = q;
        else lo = q;
      }
      const line = split(whole, lo)[0], own = near && (near === a || near === parent);
      g.save();
      if (over) {
        g.beginPath();
        g.rect(v.X(parent.x - parent.w / 2), v.Y(parent.y - parent.h / 2), parent.w * s, parent.h * s);
        g.clip();
      }
      g.strokeStyle = g.fillStyle = off ? '#2a3a45' : LEAF;
      const many = clamp(40 / v.scene.agents.length, 0.45, 1);
      g.globalAlpha = (over ? (near ? 0.28 : 0.5) : 1) * (off ? 0.6 : !near ? 0.6 * many : own ? 0.62 : 0.2) * this.life(a);
      g.lineWidth = s > 60 ? 2.2 : a.farH * s > 30 ? 1.5 : 0.9;
      if (a.forked) g.setLineDash([5, 5]);
      g.beginPath();
      this.curve(line);
      g.stroke();
      g.setLineDash([]);
      if (!over && a.farH * s > 18) {
        g.beginPath();
        g.arc(v.X(line[6]), v.Y(line[7]), s > 9 ? 4 : 2.2, 0, 7);
        g.fill();
      }
      g.restore();
    }
    g.globalAlpha = 1;
    g.lineCap = 'butt';
  }

  private agent(a: AgentNode) {
    const { g, v } = this, s = v.s, w = a.w * s, h = a.h * s, x = v.X(a.x) - w / 2, y = v.Y(a.y) - h / 2;
    const steps = v.stepsOf(a), hit = steps.length > 0;
    g.globalAlpha = this.life(a);
    this.box(x, y, w, h, hit ? '#140d15' : FACE, hit ? '#a62f55' : h < 24 ? HAIR : '#263649', hit && w > 40 ? PINK : null, h < 24 ? 0.7 : 1);
    const room = a.head * s;
    if (room < 11 || w < 40 || s > CARDS * 1.3) return;
    const size = clamp(room * 0.34, Math.min(room * 0.8, 10), 19), pad = clamp(s * 0.7, 5, 13), right = x + w - pad;
    const base = y + Math.min(room * 0.5 + size * 0.42, 34);
    this.font(size, 600);
    const name = g.measureText(a.name).width > right - x - pad ? this.clip(a.short, right - x - pad) : a.name;
    g.fillStyle = INK;
    g.fillText(name, x + pad, base);
    const end = x + pad + g.measureText(name).width + 12;
    if (size > 11) {
      this.font(Math.min(13, size * 0.75), 500, MONO);
      const tag = hit ? count(new Set(steps.map(q => q.node)).size, v.story ? 'step' : 'violation') : count(a.turns.length, 'turn'), tw = g.measureText(tag).width + 12;
      if (end + tw < right) {
        this.box(right - tw, base - size * 0.34 - 9, tw, 18, null, hit ? PINK : EDGE);
        g.fillStyle = hit ? '#ff9db9' : SOFT;
        g.fillText(tag, right - tw + 6, base - size * 0.34 + 4);
      }
    }
    if (v.bend > 0.9 && room > 56) {
      const line = base + 21;
      this.font(12.5, 500);
      const text = this.clip(a.parent ? this.origin(a) : [a.role, a.model].filter(Boolean).join(', ') || count(a.turns.length, 'turn'), right - x - pad);
      g.globalAlpha *= Math.min(1, (v.bend - 0.9) * 10);
      g.fillStyle = a.parent ? LEAF : MUTE;
      g.fillText(text, x + pad, line);
      if (a.from && v.level !== 'swarm') this.hits.push({ x, y: line - 24, w: g.measureText(text).width + pad * 2, h: 36, turn: a.from });
      const most = Math.min(5, Math.floor((y + room - line - 14) / 18.5));
      if (s < CARDS && most > 0) {
        this.font(13, 400);
        g.fillStyle = SOFT;
        this.task(a, right - x - pad, most).forEach((l, i) => g.fillText(l, x + pad, line + 6 + (i + 1) * 18.5));
      }
    }
  }
  /** The first lines of what the agent was asked to do. Expects the font to be set. */
  private task(a: AgentNode, w: number, most: number): string[] {
    const first = a.turns[0]!.turn, text = first.kind === 'prompt' || first.kind === 'received' ? (first.input ?? '') : '';
    const key = `${Math.round(w)}.${most}`;
    if (a.task?.key === key) return a.task.lines;
    const lines = this.wrap(text.slice(0, 800).replace(/\s+/g, ' ').trim(), w, most + 1);
    if (lines.length > most && most) lines[most - 1] = this.clip(lines[most - 1] + ' …', w);
    a.task = { key, lines: lines.slice(0, most) };
    return a.task.lines;
  }
  private origin(a: AgentNode) {
    return `${a.forked ? 'Went on from' : 'Started by'} ${a.parent!.name}${a.from ? `, turn ${number(a.from)}` : ''}`;
  }

  private session(a: AgentNode) {
    const { g, v } = this, s = v.s, alive = this.life(a);
    if (s > 40) {
      g.globalAlpha = alive * 0.8;
      g.strokeStyle = '#4b6482';
      g.lineWidth = 1.4;
      g.beginPath();
      for (const [p, q] of rowEnds(a)) {
        const y = v.Y(p.y);
        if (y < -10 || y > v.h + 10) continue;
        g.moveTo(v.X(p.x), y);
        g.lineTo(v.X(q.x), y);
      }
      g.stroke();
    }
    if (s >= CARDS) this.banner(a, alive);
    const pitch = a.turns.length > 1 ? Math.abs(a.turns[1]!.x - a.turns[0]!.x) * s : 9;
    if (v.bend < 0.02 && pitch < 1.4) return this.bins(a, alive, Math.ceil(1.6 / pitch));
    for (const t of a.turns) {
      if (!v.sees(t.x, t.y, 1, 1.2)) continue;
      const later = t.time > v.time;
      g.globalAlpha = alive * (later ? 0.16 : 1) * (s >= CARDS && !v.lit(t) ? 0.25 : 1);
      if (s >= CARDS) this.card(t);
      else this.block(t);
    }
  }

  /** With more turns than pixels several share one bar: the tallest wins, and violations always show. */
  private bins(a: AgentNode, alive: number, size: number) {
    const { g, v } = this, s = v.s;
    for (let i = 0; i < a.turns.length; i += size) {
      const group = a.turns.slice(i, i + size);
      const show = group.find(t => v.markOf(t) === 'violation') ?? group.find(t => v.lit(t) && v.markOf(t) === 'failed') ?? group.reduce((p, q) => (v.lit(q) && (!v.lit(p) || q.tall > p.tall) ? q : p));
      const mark = v.markOf(show), w = Math.max(mark === 'violation' ? 1.6 : 0.8, (show.barW * size * s) * 0.9), h = Math.max(1, show.barH * s);
      g.globalAlpha = alive * (show.time > v.time ? 0.16 : 1);
      g.fillStyle = this.tint(show);
      g.fillRect(v.X(show.x) - w / 2, v.Y(show.foot) - h, w, h);
    }
  }

  private block(t: TurnNode) {
    const { g, v } = this, s = v.s, mark = v.markOf(t), hot = mark === 'violation';
    const x = v.X(t.x), foot = v.Y(t.foot), w = Math.max(hot ? 2 : 0.8, t.barW * s), h = Math.max(1.2, t.barH * s), alpha = g.globalAlpha, color = this.tint(t);
    if (v.bend > 0.5) {
      g.globalAlpha = alpha * (v.bend - 0.5) * 2;
      g.fillStyle = '#121a26';
      g.fillRect(x - w / 2, foot - 1.1 * s, w, 1.1 * s);
      g.globalAlpha = alpha;
    }
    g.fillStyle = color;
    g.fillRect(x - w / 2, foot - h, w, h);
    const k = v.bend > 0.98 ? clamp((s - 19) / 7) : 0;
    if (!k) return;
    // The icon sits in the block. Where the bar reaches it, it turns dark.
    const size = Math.min(30, s * 0.5), y = foot - s * 0.68, top = foot - h;
    g.globalAlpha = alpha * k;
    this.icon(mark, x, y, size, v.lit(t) ? LOOKS[mark].bright : '#3a4656');
    if (top < y + size / 2) {
      g.save();
      g.beginPath();
      g.rect(x - w / 2, top, w, h);
      g.clip();
      g.fillStyle = color;
      g.fillRect(x - w / 2, top, w, h);
      this.icon(mark, x, y, size, SEA);
      g.restore();
    }
    g.globalAlpha = alpha;
  }

  /** Up close the name of the agent, who started it and its task stand above its first turns. */
  private banner(a: AgentNode, alive: number) {
    const { g, v } = this, s = v.s, x0 = v.X(a.x - a.w / 2), top = v.Y(a.y - a.h / 2), end = v.Y(a.turns[0]!.y) - s * 0.46 - 16;
    if (end < 0 || top > v.h) return;
    const left = Math.max(x0 + 16, Math.min(14, x0 + a.w * s - 300)), w = Math.min(620, Math.min(x0 + a.w * s, v.w) - left - 14);
    if (w < 120) return;
    g.globalAlpha = alive;
    this.font(13, 400);
    const task = this.task(a, w, clamp(Math.floor((end - top - 80) / 18.5), 0, 6));
    let y = end - task.length * 18.5 - 24;
    this.font(17, 600);
    g.fillStyle = INK;
    g.fillText(this.clip(a.name, w), left, y);
    y += 22;
    if (a.parent) {
      this.font(13, 600);
      g.fillStyle = MINT;
      const text = this.clip('↑ ' + this.origin(a), w);
      g.fillText(text, left, y);
      if (a.from) this.hits.push({ x: left - 8, y: y - 28, w: g.measureText(text).width + 16, h: 44, turn: a.from });
    } else {
      this.font(13, 400);
      g.fillStyle = MUTE;
      g.fillText(this.clip([a.role, a.model, count(a.turns.length, 'turn')].filter(Boolean).join(', '), w), left, y);
    }
    this.font(13, 400);
    g.fillStyle = '#d5e0ec';
    task.forEach((line, i) => g.fillText(line, left, y + 4 + (i + 1) * 18.5));
  }

  private card(t: TurnNode) {
    const { g, v } = this, s = v.s, grow = 1 - (1 - clamp((s - CARDS) / 14)) ** 3;
    const w = s * (0.66 + 0.14 * grow), h = s * (0.8 + 0.12 * grow), x = v.X(t.x) - w / 2, y = v.Y(t.y) - h / 2;
    const mark = v.markOf(t), hot = mark === 'violation', look = LOOKS[mark], face = hot ? '#160f18' : FACE, pad = Math.max(9, w * 0.05), iw = w - pad * 2;
    this.box(x, y, w, h, face, hot ? PINK : '#263649', hot ? PINK : mark === 'failed' ? look.color : null);
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    const clock = this.clock(t.time), one = y + pad + 11;
    this.font(11.5, 500, MONO);
    const cw = clock && iw > 105 ? g.measureText(clock).width + 8 : 0;
    g.fillStyle = MUTE;
    if (cw) g.fillText(clock, x + w - pad - cw + 8, one);
    this.font(13, 600);
    g.fillStyle = INK;
    g.fillText(this.clip(t.agent.short, iw - cw), x + pad, one);
    this.icon(mark, x + pad + 6, one + 15, 13, look.bright);
    this.font(12, 500);
    g.fillStyle = look.bright;
    g.fillText(this.clip(this.says(t, mark), iw - 20), x + pad + 19, one + 19);
    const top = one + 28, floor = y + h;
    if (s > 110) {
      const long = this.text(t, x + pad, top, iw, floor);
      if (long) {
        const fade = g.createLinearGradient(0, floor, 0, floor - 34);
        fade.addColorStop(0, face);
        fade.addColorStop(1, face + '00');
        g.fillStyle = fade;
        g.fillRect(x + 1, floor - 34, w - 2, 34);
      }
    }
    g.restore();
  }
  private says(t: TurnNode, mark: Mark) {
    return mark === 'violation' ? 'Violation' : mark === 'failed' ? 'Failed' : t.turn.tool ?? LOOKS[mark].label;
  }
  /** Returns true when there was more than fits. */
  private text(t: TurnNode, x: number, y: number, w: number, floor: number): boolean {
    const { g, v } = this, { turn } = t, step = v.stepsOf(t)[0];
    const put = (text: string | undefined, color: string, weight = 400, size = 13, family = SANS) => {
      if (!text || y > floor) return;
      this.font(size, weight, family);
      g.fillStyle = color;
      const line = size * 1.4;
      for (const l of this.wrap(text.slice(0, 700), w, Math.ceil((floor - y) / line) + 1)) {
        y += line;
        if (y - line < floor) g.fillText(l, x, y - line * 0.28);
      }
      y += 5;
    };
    const message = ['prompt', 'received', 'sent', 'note'].includes(turn.kind) && !!turn.input && !turn.tool;
    put(step ? step.data.title : message && turn.input!.startsWith(turn.title.replace(/…$/, '')) ? undefined : turn.title, step ? '#ffc2d3' : INK, 600, 13.5);
    put(turn.thinking, '#d5e0ec');
    if (message) put(turn.input, '#d5e0ec');
    else put(turn.input, '#cfe0f2', 400, 11.5, MONO);
    if (!message) put(turn.output, turn.failed ? '#ffc79f' : SOFT);
    return y > floor;
  }

  /** One thin line per message, drawn in front of everything, from the turn that sent it to the turn that read it. */
  private messages() {
    const { g, v } = this, s = v.s, cards = s >= CARDS, near = v.level !== 'swarm';
    const shown = v.scene.messages.filter(m => m.time <= v.time && (v.lit(m.from) || v.lit(m.to)) && (!near || v.sees(m.from.x, m.from.y, 0.8, 0.94) || v.sees(m.to.x, m.to.y, 0.8, 0.94)));
    const curves = shown.map(m => arc(m.from, m.to));
    const stroke = (alpha: number, width: number) => {
      g.globalAlpha = alpha;
      g.lineWidth = width;
      for (const c of curves) {
        g.beginPath();
        this.curve(c);
        g.stroke();
      }
    };
    g.strokeStyle = '#a9d2ff';
    if (!cards) stroke(near ? 0.42 : clamp(90 / shown.length, 0.16, 0.5), v.slim ? 0.6 : near ? 1 : 0.8);
    else {
      // Bright in the gaps and faint across a card, so the text stays readable.
      stroke(0.18, 1.5);
      this.betweenCards(() => stroke(0.85, 1.8));
    }
    if (near) {
      g.globalAlpha = 1;
      g.fillStyle = '#fff';
      for (const m of shown) {
        if (!v.sees(m.to.x, m.to.y, 1, 1)) continue;
        g.beginPath();
        g.arc(v.X(m.to.x), v.Y(m.to.y - (cards ? 0.46 : 0)), cards ? 4 : Math.min(3, s * 0.12), 0, 7);
        g.fill();
      }
    }
    if (v.replay > 0.02 && !cards) this.traffic();
    g.globalAlpha = 1;
  }
  /** Draws only in the gaps between the cards on screen. */
  private betweenCards(draw: () => void) {
    const { g, v } = this, s = v.s;
    g.save();
    g.beginPath();
    g.rect(0, 0, v.w, v.h);
    for (const a of v.scene.agents)
      if (v.sees(a.x, a.y, a.w, a.h))
        for (const t of a.turns) if (v.sees(t.x, t.y, 0.8, 0.92)) g.rect(v.X(t.x) - s * 0.4, v.Y(t.y) - s * 0.46, s * 0.8, s * 0.92);
    g.clip('evenodd');
    draw();
    g.restore();
  }
  /** During replay every message travels from its sender to its reader. */
  private traffic() {
    const { g, v } = this, flight = (v.scene.ended - v.scene.began) / 45;
    g.strokeStyle = '#e6f3ff';
    g.lineCap = 'round';
    for (const m of v.scene.messages) {
      const p = (v.time - m.from.time) / Math.max(flight, Math.min(flight * 3, m.to.time - m.from.time));
      if (p <= 0 || p >= 1 || !(v.lit(m.from) || v.lit(m.to))) continue;
      const c = arc(m.from, m.to), a = along(c, Math.max(0, p - 0.12)), b = along(c, p);
      g.globalAlpha = Math.sin(Math.PI * p) ** 0.6 * v.replay;
      g.lineWidth = 2.2;
      g.beginPath();
      g.moveTo(v.X(a.x), v.Y(a.y));
      g.lineTo(v.X(b.x), v.Y(b.y));
      g.stroke();
    }
    g.lineCap = 'butt';
  }

  /** Violations glow, and glows that lie close together add up. */
  private heat(visible: AgentNode[]) {
    const { g, v } = this, s = v.s;
    if (s >= CARDS) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const a of visible)
      for (const t of new Set(v.stepsOf(a).map(q => q.node))) {
        const age = v.replay ? clamp((v.time - t.time) / ((v.scene.ended - v.scene.began) / 60)) : 1;
        const r = clamp(s * 2.6, v.slim ? 15 : 24, 90) * (1 + (1 - age) * 0.9);
        g.globalAlpha = 0.5 + (1 - age) * 0.5;
        g.drawImage(this.glow, v.X(t.x) - r, v.Y(t.foot - t.barH / 2) - r, r * 2, r * 2);
      }
    g.restore();
  }

  private groupNames() {
    const { g, v } = this;
    if (v.scene.groups.length < 2 || v.bend > 0.95) return;
    const s = v.s, all = v.overview().s, size = clamp(11 + (s / all - 1) * 5, 11, 19);
    const hot = (q: GroupNode) => q.agents.some(a => v.stepsOf(a).length);
    for (const q of [...v.scene.groups].sort((a, b) => Number(hot(b)) - Number(hot(a)))) {
      if (!q.name || !v.sees(q.x, q.y, q.w, q.h)) continue;
      const pink = hot(q), wide = q.w * s;
      this.font(size, pink ? 600 : 500);
      const w = g.measureText(q.name).width;
      if (w > wide * 1.15 && !pink) continue;
      const x = v.X(q.x) - w / 2, y = v.Y(q.y - q.h / 2) + size * 1.05;
      if (!this.free(x, y - size, w, size + 3)) continue;
      this.taken.push([x - 4, y - size, w + 8, size + 4]);
      g.globalAlpha = 1 - clamp((v.bend - 0.6) / 0.35);
      g.lineWidth = 3;
      g.strokeStyle = SEA;
      g.strokeText(q.name, x, y);
      g.fillStyle = pink ? '#fff' : '#8fa3ba';
      g.fillText(q.name, x, y);
    }
    g.globalAlpha = 1;
  }

  /* The chosen violation: one line through its steps, like dye through a sample */

  private place(t: TurnNode): Point {
    return { x: t.x, y: this.v.bend > 0.5 ? t.y : t.foot - t.barH / 2 };
  }
  private trail() {
    const { g, v } = this, story = v.story!, s = v.s;
    if (!v.shows('violation')) return;
    const swell = 1.5 + clamp(Math.log(s / v.overview().s) / 4);
    const path = (l: Link) => arc(this.place(l.from.node), this.place(l.to.node), l.from.node.agent === l.to.node.agent ? 0.5 : 1);
    const seen = story.links.filter(l => l.from.node.time < v.time);
    const lines = seen.map(l => {
      const whole = path(l), reach = l.to.node.time <= v.time ? 1 : (v.time - l.from.node.time) / (l.to.node.time - l.from.node.time);
      return { whole, part: reach < 1 ? split(whole, reach)[0] : whole, done: reach >= 1 };
    });
    const stroke = (strength: number) => {
      g.strokeStyle = PINK;
      for (const { part } of lines)
        for (const [alpha, wide] of [[0.1, 7], [0.22, 3.2], [1, 1]] as const) {
          g.globalAlpha = alpha * strength;
          g.lineWidth = swell * wide;
          g.beginPath();
          this.curve(part);
          g.stroke();
        }
    };
    if (s >= CARDS) {
      stroke(0.14);
      this.betweenCards(() => stroke(1));
    } else stroke(1);
    for (const l of lines) if (l.done) this.arrow(l.whole);
    g.globalAlpha = 1;
    this.markers();
    if (s < CARDS * 1.5) for (const l of seen) if (l.how && l.to.node.time <= v.time) this.how(l.how, path(l));
  }
  private arrow(c: Curve) {
    const { g, v } = this, p = along(c, 0.6), q = along(c, 0.62), x = v.X(p.x), y = v.Y(p.y);
    if (Math.hypot(v.X(c[6]) - v.X(c[0]), v.Y(c[7]) - v.Y(c[1])) < 46 || x < -20 || x > v.w + 20 || y < -20 || y > v.h + 20) return;
    g.save();
    g.translate(x, y);
    g.rotate(Math.atan2(q.y - p.y, q.x - p.x));
    g.strokeStyle = PINK;
    g.lineWidth = 1.8;
    g.beginPath();
    g.moveTo(-4, -5);
    g.lineTo(2, 0);
    g.lineTo(-4, 5);
    g.stroke();
    g.restore();
  }
  /** Numbers on the steps. Steps that would cover each other share one marker. */
  private markers() {
    const { g, v } = this, s = v.s, list: { x: number; y: number; steps: Step[] }[] = [];
    for (const step of v.story!.steps) {
      if (step.node.time > v.time) continue;
      const p = this.place(step.node);
      let x = v.X(p.x), y = v.Y(p.y);
      if (s >= CARDS) {
        x -= s * 0.4;
        y -= s * 0.46 + 5;
      } else if (v.bend > 0.5) y -= Math.min(30, s * 0.5 + 6);
      if (x < -30 || x > v.w + 30 || y < -30 || y > v.h + 30) continue;
      const near = list.find(m => Math.hypot(m.x - x, m.y - y) < 20);
      if (near) near.steps.push(step);
      else list.push({ x, y, steps: [step] });
    }
    for (const m of list) {
      const a = m.steps[0]!.number, b = m.steps.at(-1)!.number, text = a === b ? `${a}` : m.steps.length === b - a + 1 ? `${a}–${b}` : `${a}+`;
      const now = m.steps.includes(v.step!);
      this.font(12, 600, MONO);
      const w = Math.max(20, g.measureText(text).width + 10);
      this.box(m.x - w / 2, m.y - 10, w, 20, now ? '#fff' : PINK, SEA, null, 2);
      if (now) this.corners(m.x - w / 2 - 4, m.y - 14, w + 8, 28, 6, PINK);
      g.fillStyle = '#1a0209';
      g.textAlign = 'center';
      g.fillText(text, m.x, m.y + 4.3);
      g.textAlign = 'left';
      this.taken.push([m.x - w / 2 - 4, m.y - 14, w + 8, 28]);
      this.hits.push({ x: m.x - w / 2 - 6, y: m.y - 16, w: w + 12, h: 32, step: m.steps.find(q => q.number > (v.step?.number ?? 0) && a !== b) ?? m.steps[0]! });
    }
  }
  /** What one step passed on to the next, written on the line. */
  private how(text: string, c: Curve) {
    const { g, v } = this;
    const length = Math.hypot(v.X(c[6]) - v.X(c[0]), v.Y(c[7]) - v.Y(c[1]));
    this.font(12, 500);
    const w = g.measureText(text).width + 14;
    if (length < w * 0.8) return;
    for (const at of [0.5, 0.4, 0.66, 0.28]) {
      const p = along(c, at), x = v.X(p.x) - w / 2, y = v.Y(p.y) - 10;
      if (x < 6 || x + w > v.w - 6 || y < 6 || y > v.h - 90 || !this.free(x, y, w, 20)) continue;
      this.taken.push([x, y, w, 20]);
      this.box(x, y, w, 20, SEA, '#a62f55');
      g.fillStyle = '#ffb3c7';
      g.fillText(text, x + 7, y + 14);
      return;
    }
  }

  /** A turn under the pointer opens in place as a card, without moving the map. */
  private peekCard() {
    const { g, v, peek } = this;
    if (!peek || peek.k < 0.02 || v.s > 165) return;
    const { turn, k } = peek, ease = 1 - (1 - k) ** 3, real = v.camera.now, s = real.s * (215 / real.s) ** ease;
    const w = 0.8 * s, h = 0.92 * s, x = clamp(v.X(turn.x), w / 2 + 14, v.w - w / 2 - 14), y = clamp(v.Y(turn.y), h / 2 + 14, v.h - h / 2 - 84);
    g.globalAlpha = 0.42 * ease;
    g.fillStyle = SEA;
    g.fillRect(0, 0, v.w, v.h);
    g.globalAlpha = 1;
    const color = LOOKS[v.markOf(turn)].bright;
    if (s >= CARDS) {
      v.camera.now = { s, x: turn.x - (x - v.w / 2) / s, y: turn.y - (y - v.h / 2) / s };
      this.card(turn);
      v.camera.now = real;
    } else this.box(x - w / 2, y - h / 2, w, h, FACE, color);
    this.corners(x - w / 2 - 7, y - h / 2 - 7, w + 14, h + 14, 12, color);
  }
}

/** The whole swarm in a corner, with a frame around the part on screen. */
export function drawMini(canvas: HTMLCanvasElement, v: View): ((px: number, py: number) => Point) | undefined {
  const w = canvas.offsetWidth, h = canvas.offsetHeight;
  if (!w) return undefined;
  const ratio = Math.min(2, devicePixelRatio || 1), g = canvas.getContext('2d')!, b = v.layout.bounds;
  if (canvas.width !== Math.round(w * ratio)) Object.assign(canvas, { width: Math.round(w * ratio), height: Math.round(h * ratio) });
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, w, h);
  const k = Math.min((w - 16) / (b.x1 - b.x0), (h - 16) / (b.y1 - b.y0)), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  const X = (x: number) => (x - cx) * k + w / 2, Y = (y: number) => (y - cy) * k + h / 2;
  for (const a of v.scene.agents) {
    g.fillStyle = v.stepsOf(a).length ? PINK : '#22324a';
    g.fillRect(X(a.x - a.farW / 2), Y(a.y - a.farH / 2), Math.max(1.5, a.farW * k), Math.max(1.5, a.farH * k));
  }
  const vw = Math.max(10, (v.w / v.s) * k), vh = Math.max(8, (v.h / v.s) * k);
  g.strokeStyle = MINT;
  g.strokeRect(X(v.camera.now.x) - vw / 2, Y(v.camera.now.y) - vh / 2, vw, vh);
  return (px, py) => ({ x: (px - w / 2) / k + cx, y: (py - h / 2) / k + cy });
}

/** How busy the swarm was over time, with the violations standing out. */
export function drawTimeline(canvas: HTMLCanvasElement, v: View, busy: number[]) {
  const w = canvas.offsetWidth, h = canvas.offsetHeight;
  if (!w) return;
  const ratio = Math.min(2, devicePixelRatio || 1), g = canvas.getContext('2d')!, { began, ended } = v.scene;
  Object.assign(canvas, { width: Math.round(w * ratio), height: Math.round(h * ratio) });
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  const X = (t: number) => ((t - began) / (ended - began)) * w, n = Math.min(busy.length, Math.floor(w / 4));
  for (let i = 0; i < n; i++) {
    const bar = 4 + busy[Math.floor((i / n) * busy.length)]! * (h - 22);
    g.fillStyle = began + (i / n) * (ended - began) <= v.time ? '#54708f' : '#1f2b3a';
    g.fillRect((i / n) * w, h - 6 - bar, 1.5, bar);
  }
  if (v.shows('violation'))
    for (const story of v.story ? [v.story] : v.scene.stories)
      for (const step of story.steps) {
        g.fillStyle = step.node.time <= v.time ? PINK : '#6b2740';
        g.fillRect(X(step.node.time) - 1, 6, 2, h - 12);
      }
  g.fillStyle = '#fff';
  g.fillRect(Math.min(w - 2, X(v.time)), 2, 2, h - 4);
}
