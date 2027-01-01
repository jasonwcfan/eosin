import type { Point } from './scene.ts';

/** `x` and `y` are the world point in the middle of the screen, `s` is pixels per world unit. */
export interface Cam extends Point {
  s: number;
}

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Moves in two ways: it flies to a place, or it eases toward `target` while someone scrolls or drags. */
export class Camera {
  now: Cam = { x: 0, y: 0, s: 1 };
  target: Cam = { x: 0, y: 0, s: 1 };
  private flight: { start: number; ms: number; at: (k: number) => Cam } | undefined;

  get flying() {
    return !!this.flight;
  }

  jump(to: Cam) {
    this.flight = undefined;
    this.now = { ...to };
    this.target = { ...to };
  }

  stop() {
    this.flight = undefined;
    this.target = { ...this.now };
  }

  /** Smooth zooming and panning after van Wijk and Nuij: it zooms out a little on a long way. */
  fly(to: Cam, width: number, time: number) {
    if (still()) return this.jump(to);
    const from = { ...this.now };
    const w0 = width / from.s, w1 = width / to.s, dx = to.x - from.x, dy = to.y - from.y;
    const d2 = dx * dx + dy * dy, d = Math.sqrt(d2), rho = 1.35, r2 = rho * rho;
    let length: number;
    let path: (s: number) => [along: number, width: number];
    if (d < 1e-6 * w0) {
      length = Math.abs(Math.log(w1 / w0)) / rho;
      const sign = w1 < w0 ? -1 : 1;
      path = s => [0, w0 * Math.exp(sign * rho * s)];
    } else {
      const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * d2) / (2 * w0 * r2 * d), b1 = (w1 * w1 - w0 * w0 - r2 * r2 * d2) / (2 * w1 * r2 * d);
      const a0 = -Math.asinh(b0), a1 = -Math.asinh(b1);
      length = (a1 - a0) / rho;
      path = s => [(w0 / (r2 * d)) * (Math.cosh(a0) * Math.tanh(rho * s + a0) - Math.sinh(a0)), (w0 * Math.cosh(a0)) / Math.cosh(rho * s + a0)];
    }
    this.flight = {
      start: time,
      ms: Math.min(2300, Math.max(420, length * 290)),
      at: k => {
        if (k >= 1) return { ...to };
        const [along, w] = path(k * length);
        return { x: from.x + along * dx, y: from.y + along * dy, s: width / w };
      },
    };
    this.target = { ...to };
  }

  /** Returns true when the picture changed. */
  tick(time: number, dt: number): boolean {
    if (this.flight) {
      const t = Math.min(1, Math.max(0, (time - this.flight.start) / this.flight.ms));
      this.now = this.flight.at(t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
      if (t >= 1) this.flight = undefined;
      return true;
    }
    const { now, target } = this;
    const moved = (Math.abs(target.x - now.x) + Math.abs(target.y - now.y)) * now.s;
    if (now.s === target.s && moved < 0.05) return false;
    const k = still() ? 1 : 1 - Math.exp(-dt * 0.018);
    const ratio = Math.log(target.s / now.s), near = Math.abs(ratio) < 4e-4;
    const s = near ? target.s : now.s * Math.exp(ratio * k);
    // The point under the pointer must stay put on the way, so the move follows the zoom and not the clock.
    const share = near ? k : (1 / now.s - 1 / s) / (1 / now.s - 1 / target.s);
    this.now = { x: now.x + (target.x - now.x) * share, y: now.y + (target.y - now.y) * share, s };
    return true;
  }
}
