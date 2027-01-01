import type { AgentNode, GroupNode, Scene, TurnNode } from './scene.ts';

/** World units. A turn stands on a cell one unit wide and ROW high. */
const ROW = 1.3;
const HEAD = 3.6;
/** A small swarm does not fill the screen, so that there is still something to zoom into. */
const MAX_SCALE = 18;

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const noise = (seed: number, k: number) => (((seed * 2654435761 + k * 40503) >>> 0) % 9973) / 9973 - 0.5;

/**
 * Pushes boxes apart until none overlap, while a light pull keeps them near the middle and near what they belong to.
 * Returns how many pairs still overlap.
 */
function settle(boxes: Box[], bounds: { w: number; h: number } | undefined, aspect: number, rounds: number, pullTo?: (i: number) => Box | undefined): number {
  let left = 0;
  const cell = Math.max(...boxes.map(b => Math.max(b.w, b.h)), 1e-6);
  for (let round = 0; round < rounds; round++) {
    const calm = Math.max(0, 1 - round / (rounds * 0.65));
    left = 0;
    boxes.forEach((b, i) => {
      b.x *= 1 - 0.01 * calm;
      b.y *= 1 - 0.01 * calm * aspect;
      const to = pullTo?.(i);
      if (!to) return;
      const dx = to.x - b.x, dy = to.y - b.y, d = Math.hypot(dx, dy) || 1;
      const far = d - (b.w + to.w) * 0.62;
      b.x += (dx / d) * far * 0.03 * calm;
      b.y += (dy / d) * far * 0.03 * calm;
    });
    const grid = new Map<number, number[]>();
    const key = (x: number, y: number) => x * 73856093 + y * 19349663;
    boxes.forEach((b, i) => {
      const k = key(Math.floor(b.x / cell), Math.floor(b.y / cell));
      const there = grid.get(k);
      if (there) there.push(i);
      else grid.set(k, [i]);
    });
    boxes.forEach((a, i) => {
      const cx = Math.floor(a.x / cell), cy = Math.floor(a.y / cell);
      for (let gx = cx - 1; gx <= cx + 1; gx++)
        for (let gy = cy - 1; gy <= cy + 1; gy++)
          for (const j of grid.get(key(gx, gy)) ?? []) {
            if (j <= i) continue;
            const b = boxes[j]!, dx = b.x - a.x, dy = b.y - a.y;
            const ox = (a.w + b.w) / 2 - Math.abs(dx), oy = (a.h + b.h) / 2 - Math.abs(dy);
            if (ox <= 0 || oy <= 0) continue;
            if (Math.min(ox, oy) > cell * 0.02) left++;
            const weight = (b.w * b.h) / (a.w * a.h + b.w * b.h);
            if (ox < oy) {
              const push = Math.sign(dx || 1) * ox * 0.55;
              a.x -= push * weight;
              b.x += push * (1 - weight);
            } else {
              const push = Math.sign(dy || 1) * oy * 0.55;
              a.y -= push * weight;
              b.y += push * (1 - weight);
            }
          }
    });
    if (bounds)
      for (const b of boxes) {
        b.x = Math.max((b.w - bounds.w) / 2, Math.min((bounds.w - b.w) / 2, b.x));
        b.y = Math.max((b.h - bounds.h) / 2, Math.min((bounds.h - b.h) / 2, b.y));
      }
  }
  return left;
}

export interface Layout {
  bounds: Bounds;
  /** Pixels per world unit when the whole swarm fits the screen. */
  scale: number;
}

/**
 * Gives every agent one place that holds at every zoom. An agent needs room twice: as a row of bars of a fixed size on
 * screen when the whole swarm is visible, and as a grid of turns up close. The map is made as wide as the larger needs.
 */
export function layOut(scene: Scene, width: number, height: number): Layout {
  const { agents, groups } = scene;
  const slim = width < 640 ? 0.55 : 1;
  for (const a of agents) {
    a.gridW = a.cols + 2;
    a.gridH = HEAD + 0.5 + Math.ceil(a.turns.length / a.cols) * ROW;
  }
  const sizeOf = (a: AgentNode, share: number) => {
    const w = ((a.from ? 84 : 150) * slim + 60 * Math.sqrt(Math.min(1, a.turns.length / 260))) * share;
    return { w, h: Math.max(Math.min(25, w * 0.6), (a.from ? 40 : 66) * Math.sqrt(slim) * share) };
  };
  let share = 1.7;
  const covered = () => agents.reduce((sum, a) => sum + sizeOf(a, share).w * sizeOf(a, share).h, 0) / (width * height);
  while (covered() > (groups.length > 1 ? 0.24 : 0.4)) share *= 0.96;
  const boxes = new Map(agents.map(a => [a, { x: 0, y: 0, w: 0, h: 0 }]));
  const plates = new Map(groups.map(g => [g, { x: 0, y: 0, w: 0, h: 0 }]));
  let world = Math.max(20, width / MAX_SCALE), scale = 1, label = 0;

  for (let attempt = 0; attempt < 90; attempt++, world *= 1.05) {
    scale = width / world;
    label = groups.length > 1 ? Math.min(20, 90 * share) : 0;
    const gap = Math.max(1, Math.min(7, 7 * share));
    const tall = height / scale;
    let area = 0, widest = 0, highest = 0;
    for (const a of agents) {
      const box = boxes.get(a)!, size = sizeOf(a, share);
      box.w = Math.max(a.gridW + 1.6, (size.w + gap) / scale);
      box.h = Math.max(a.gridH + 1.6, (size.h + gap) / scale);
      area += box.w * box.h;
      widest = Math.max(widest, box.w);
      highest = Math.max(highest, box.h);
    }
    if (area > (groups.length > 1 ? 0.5 : 0.64) * world * tall || widest > world || highest > tall) continue;
    if (groups.length === 1) {
      place(agents, boxes, world / tall, { w: world, h: tall });
      if (!overlaps(agents, boxes)) break;
      share *= 0.97;
      continue;
    }
    const aspect = Math.min(2.2, Math.max(0.8, world / tall));
    for (const g of groups) {
      place(g.agents, boxes, aspect);
      const b = boundsOf(g.agents, boxes), plate = plates.get(g)!;
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      for (const a of g.agents) {
        const box = boxes.get(a)!;
        box.x -= cx;
        box.y -= cy;
      }
      plate.w = b.x1 - b.x0 + label * 0.7 / scale;
      plate.h = b.y1 - b.y0 + (label * 1.5) / scale;
    }
    const list = [...plates.values()];
    const plated = list.reduce((sum, p) => sum + p.w * p.h, 0) / (world * tall);
    if (plated > 0.84 || list.some(p => p.w > world || p.h > tall)) {
      share *= 0.97;
      world *= Math.max(1, Math.min(1.3, Math.sqrt(plated / 0.84)) / 1.05);
      continue;
    }
    list.forEach((p, i) => {
      const r = Math.sqrt((i + 0.5) / list.length) * 0.5, turn = i * 2.39996;
      p.x = Math.cos(turn) * r * world;
      p.y = Math.sin(turn) * r * tall;
    });
    if (settle(list, { w: world, h: tall }, world / tall, 360) === 0) break;
    share *= 0.97;
  }

  for (const g of groups) {
    const plate = plates.get(g)!;
    for (const a of g.agents) {
      const box = boxes.get(a)!, size = sizeOf(a, share);
      a.x = box.x + plate.x;
      a.y = box.y + plate.y + (label / 2) / scale;
      a.farW = size.w / scale;
      a.farH = size.h / scale;
      const left = a.x - a.gridW / 2 + 1.5, top = a.y - a.gridH / 2 + HEAD + 0.5;
      for (const t of a.turns) {
        t.gridX = left + (t.index % a.cols);
        t.gridY = top + Math.floor(t.index / a.cols) * ROW;
      }
    }
    Object.assign(g, groups.length > 1 ? { x: plate.x, y: plate.y, w: plate.w, h: plate.h } : { x: 0, y: 0, w: world, h: height / scale });
  }
  return { scale, bounds: { x0: -world / 2, x1: world / 2, y0: -height / scale / 2, y1: height / scale / 2 } };
}

function boundsOf(agents: AgentNode[], boxes: Map<AgentNode, Box>): Bounds {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const a of agents) {
    const { x, y, w, h } = boxes.get(a)!;
    b.x0 = Math.min(b.x0, x - w / 2);
    b.x1 = Math.max(b.x1, x + w / 2);
    b.y0 = Math.min(b.y0, y - h / 2);
    b.y1 = Math.max(b.y1, y + h / 2);
  }
  return b;
}

function overlaps(agents: AgentNode[], boxes: Map<AgentNode, Box>): boolean {
  const list = agents.map(a => boxes.get(a)!);
  return list.some((a, i) => list.some((b, j) => j > i && Math.min((a.w + b.w) / 2 - Math.abs(a.x - b.x), (a.h + b.h) / 2 - Math.abs(a.y - b.y)) > 0.8));
}

/** Starts each agent near the one that started it, then lets them settle. */
function place(agents: AgentNode[], boxes: Map<AgentNode, Box>, aspect: number, bounds?: { w: number; h: number }) {
  const inside = new Set(agents);
  const area = agents.reduce((sum, a) => sum + boxes.get(a)!.w * boxes.get(a)!.h, 0);
  const w = bounds?.w ?? Math.sqrt(area * aspect * 1.3), h = bounds?.h ?? w / aspect;
  const parent = (a: AgentNode) => (a.from && inside.has(a.from.agent) ? a.from.agent : undefined);
  const roots = agents.filter(a => !parent(a));
  const done = new Set<AgentNode>();
  const start = (a: AgentNode) => {
    if (done.has(a)) return;
    done.add(a);
    const box = boxes.get(a)!, up = parent(a);
    if (up) {
      start(up);
      const from = boxes.get(up)!, turn = (noise(a.seed, 3) + 0.5) * Math.PI * 2, r = 0.25 + 0.15 * noise(a.seed, 5);
      box.x = from.x * 0.75 + Math.cos(turn) * w * r;
      box.y = from.y * 0.75 + Math.sin(turn) * h * r;
    } else {
      const turn = ((roots.indexOf(a) + 0.62) / roots.length) * Math.PI * 2, r = roots.length === 1 ? 0 : 0.28;
      box.x = Math.cos(turn) * w * r + noise(a.seed, 3) * w * 0.06;
      box.y = Math.sin(turn) * h * r + noise(a.seed, 5) * h * 0.06;
    }
  };
  agents.forEach(start);
  settle(agents.map(a => boxes.get(a)!), bounds, aspect, agents.length > 200 ? 260 : 420, i => {
    const up = parent(agents[i]!);
    return up && boxes.get(up);
  });
}

/** Moves every agent between its two shapes: 0 is a row of bars, 1 is a grid of turns. */
export function morph(scene: Scene, scale: number, k: number) {
  const mix = (a: number, b: number) => a + (b - a) * k;
  for (const a of scene.agents) {
    a.w = mix(a.farW, a.gridW);
    a.h = mix(a.farH, a.gridH);
    const name = a.farH * scale > 34 ? Math.min(a.farH * 0.55, 19 / scale) : 0;
    a.head = mix(name, HEAD);
    const pad = Math.min(5 / scale, a.farW * 0.08);
    const pitch = (a.farW - pad * 2) / a.turns.length;
    const foot = a.y + a.farH / 2 - Math.min(4 / scale, a.farH * 0.14);
    const room = a.farH - name - Math.min(8 / scale, a.farH * 0.28);
    const left = a.x - a.farW / 2 + pad;
    for (const t of a.turns) {
      t.x = mix(left + (t.index + 0.5) * pitch, t.gridX);
      t.foot = mix(foot, t.gridY + 0.56);
      t.y = mix(foot - room * 0.4, t.gridY);
      t.barH = mix(room * t.tall, 1.1 * Math.max(0.2, t.tall));
      t.barW = mix(pitch * 0.72, 0.66);
    }
  }
}

export const rowEnds = (a: AgentNode): [TurnNode, TurnNode][] => {
  const rows: [TurnNode, TurnNode][] = [];
  for (let i = 0; i < a.turns.length; i += a.cols) rows.push([a.turns[i]!, a.turns[Math.min(i + a.cols, a.turns.length) - 1]!]);
  return rows;
};

export type { GroupNode };
