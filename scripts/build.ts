import { build } from 'esbuild';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/** Writes dist: the command line tool, the library and the viewer as one page that needs nothing else. */

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const font = async (name: string, family: string, weight: string, file: string) => {
  const data = await readFile(at(`node_modules/@fontsource${file}`), 'base64');
  return `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};src:url(data:font/woff2;base64,${data}) format("woff2")}/*${name}*/`;
};

await rm(at('dist'), { recursive: true, force: true });
await mkdir(at('dist'));

const [script, style, html, ...fonts] = await Promise.all([
  build({ entryPoints: [at('src/viewer/main.ts')], bundle: true, minify: true, format: 'esm', target: 'es2023', write: false, charset: 'utf8' }).then(r => r.outputFiles[0]!.text),
  build({ entryPoints: [at('src/viewer/style.css')], minify: true, write: false }).then(r => r.outputFiles[0]!.text),
  readFile(at('src/viewer/index.html'), 'utf8'),
  ...[400, 500, 600].map(w => font('Space Grotesk, OFL 1.1', 'Space Grotesk', `${w}`, `/space-grotesk/files/space-grotesk-latin-${w}-normal.woff2`)),
  ...[400, 500, 600].map(w => font('IBM Plex Mono, OFL 1.1', 'IBM Plex Mono', `${w}`, `/ibm-plex-mono/files/ibm-plex-mono-latin-${w}-normal.woff2`)),
  build({
    entryPoints: [at('src/cli.ts'), at('src/index.ts')],
    outdir: at('dist'), bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node22', logLevel: 'warning',
  }),
]);
// A replacement function, because `$&` in the code would otherwise be read as a pattern.
const page = html
  .replace('/*STYLE*/', () => fonts.slice(0, 6).join('') + style)
  .replace('/*SCRIPT*/', () => script.replaceAll('</script', '<\\/script'));
await writeFile(at('dist/viewer.html'), page);
console.log(`dist/viewer.html ${(page.length / 1024).toFixed(0)} KB`);
