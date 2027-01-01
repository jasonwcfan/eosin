import { existsSync, readFileSync } from 'node:fs';
import { TraceError } from './check.ts';
import type { SwarmTrace } from './trace.ts';

const places = [new URL('./viewer.html', import.meta.url), new URL('../dist/viewer.html', import.meta.url)];

/** The viewer as one HTML page. Without changes it shows the sample trace. */
export function viewerPage(): string {
  const place = places.find(p => existsSync(p));
  if (!place) throw new TraceError(['the viewer is not built yet. Run: npm run build']);
  return readFileSync(place, 'utf8');
}

/** One HTML file that shows `trace` and needs no server and no network. */
export function exportPage(trace: SwarmTrace): string {
  const data = JSON.stringify(trace).replaceAll('<', '\\u003c');
  return viewerPage().replace('<!--TRACE-->', () => `<script type="application/json" id="trace">${data}</script>`);
}

export const servedPage = () => viewerPage().replace('<head>', '<head>\n<meta name="eosin-served">');
