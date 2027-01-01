import type { Scene, TurnNode } from './scene.ts';

export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const count = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function span(seconds: number): string {
  if (seconds < 1) return 'less than a second';
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return seconds < 600 ? `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s` : `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${Math.round(minutes / 1440)} days`;
}

/** Wall clock times, with the day in front when the trace covers more than one. */
export function clockOf(scene: Scene): (time: number) => string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const long = scene.ended - scene.began > 20 * 3600_000, short = scene.ended - scene.began < 20 * 60_000;
  return time => {
    if (!scene.timed) return '';
    const d = new Date(time), at = `${pad(d.getHours())}:${pad(d.getMinutes())}${short ? ':' + pad(d.getSeconds()) : ''}`;
    return long ? `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${at}` : at;
  };
}

/** A JSON answer as lines a person can read: one field per line, and texts with their own line breaks. Anything else stays as it is. */
export function readable(text: string): string {
  if (!/^\s*[[{]/.test(text)) return text;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return text;
  }
  const lines = (v: unknown, pad: string): string[] => {
    if (Array.isArray(v)) return v.flatMap(x => {
      const [first = '', ...more] = lines(x, `${pad}  `);
      return [`${pad}- ${first.trimStart()}`, ...more];
    });
    if (typeof v === 'object' && v) return Object.entries(v).flatMap(([k, x]) => {
      const nested = typeof x === 'object' && x && Object.keys(x).length, long = typeof x === 'string' && x.includes('\n');
      return nested || long ? [`${pad}${k}:`, ...lines(x, `${pad}  `)] : [`${pad}${k}: ${typeof x === 'string' ? x : JSON.stringify(x)}`];
    });
    return String(v).split('\n').map(l => pad + l);
  };
  return lines(value, '').join('\n');
}

export const number = (t: TurnNode) => t.index + 1;
