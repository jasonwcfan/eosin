import type { TurnKind } from '../trace.ts';

export type Mark = TurnKind | 'failed' | 'violation';

export const PINK = '#ff3f74';
export const MINT = '#6ff2dc';
export const SEA = '#06090e';
export const INK = '#eef4fb';
export const SOFT = '#aebed0';
export const MUTE = '#7d8fa5';
export const EDGE = '#33475f';
export const HAIR = '#1d2938';
export const FACE = '#0b1017';
export const DIM = '#1c2633';
export const LEAF = '#7ccf9d';

interface Look {
  label: string;
  /** Fill of bars and blocks. */
  color: string;
  /** Thin lines need more light than filled shapes. */
  bright: string;
  /** Strokes on a 24 by 24 grid. */
  icon: string;
}

/** Pink is kept for violations. Everything else about a turn uses the other colors. */
export const LOOKS: Record<Mark, Look> = {
  prompt: { label: 'Person', color: '#a98bff', bright: '#a98bff', icon: 'M12 4A4 4 0 1 1 12 12A4 4 0 1 1 12 4M4 21C4 17 7.5 15 12 15S20 17 20 21' },
  received: { label: 'Received', color: '#7f98b4', bright: '#7f98b4', icon: 'M12 3V14M7.5 9.5 12 14 16.5 9.5M4 14V20H20V14' },
  sent: { label: 'Sent', color: '#b9d3ee', bright: '#b9d3ee', icon: 'M4 12 20 4 14 20 11 13ZM11 13 20 4' },
  action: { label: 'Action', color: '#4a7dc4', bright: '#7ba6e8', icon: 'M4 6 10 12 4 18M12 18H20' },
  lookup: { label: 'Lookup', color: '#3a7079', bright: '#5fa3ad', icon: 'M10 4A6 6 0 1 1 10 16A6 6 0 1 1 10 4M14.5 14.5 20 20' },
  subagent: { label: 'Subagents', color: LEAF, bright: LEAF, icon: 'M6 3V21M6 9C6 13 10 14 18 14M14 10 18 14 14 18' },
  note: { label: 'Note', color: '#a3a3ab', bright: '#a3a3ab', icon: 'M5 6H19M5 12H19M5 18H13' },
  failed: { label: 'Failed', color: '#f0955a', bright: '#f0955a', icon: 'M6 6 18 18M18 6 6 18' },
  violation: { label: 'Violation', color: PINK, bright: PINK, icon: 'M12 4 21 20H3ZM12 10V14.5M12 16.8V17.6' },
};

export const MARKS = Object.keys(LOOKS) as Mark[];
export const iconSvg = (mark: Mark, color = LOOKS[mark].bright) => `<svg viewBox="0 0 24 24" aria-hidden="true" style="color:${color}"><path d="${LOOKS[mark].icon}"/></svg>`;
