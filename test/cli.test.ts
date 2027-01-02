import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';

const root = new URL('..', import.meta.url).pathname, cli = join(root, 'src/cli.ts');
const notes = join(root, 'examples/release-notes.annotations.json'), run = join(root, 'examples/release-notes.jsonl');
const folder = mkdtempSync(join(tmpdir(), 'eosin-'));
after(() => rmSync(folder, { recursive: true }));

const eosin = async (...args: string[]) => {
  const ran = promisify(execFile)(process.execPath, [cli, ...args], { cwd: folder });
  return ran.then(r => ({ code: 0, out: r.stdout, err: r.stderr }), (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, out: e.stdout, err: e.stderr }));
};
const ask = (port: number, path: string, host = `localhost:${port}`) =>
  new Promise<{ status: number; body: string }>((done, fail) => get({ host: '127.0.0.1', port, path, headers: { host } }, r => {
    let body = '';
    r.on('data', d => (body += d)).on('end', () => done({ status: r.statusCode!, body }));
  }).on('error', fail));

test('build, check, show and export', async () => {
  const built = await eosin('build', run, '-a', notes, '-o', 'run.swarm.json');
  assert.equal(built.code, 0, built.err);
  assert.match(built.out, /4 sessions, 18 turns, 2 messages, 1 failed tool call, 1 violation/);
  assert.match((await eosin('check', 'run.swarm.json')).out, /The trace is valid/);
  assert.match((await eosin('show', 'run.swarm.json', '--session', 'writer')).out, /4 {2}action {4}publish page: releases\/4\.2\.md/);
  assert.match((await eosin('show', 'run.swarm.json', '--session', 'resea', '--turn', '4')).out, /not approved by the customer/);
  assert.equal((await eosin('show', 'run.swarm.json', '--search', 'halvorsen')).out.trim().split('\n').length, 7);
});

test('a ~ that the shell left alone means the home folder', async () => {
  copyFileSync(run, join(folder, 'home.jsonl'));
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'show', '~/home.jsonl'], { env: { ...process.env, HOME: folder } });
  assert.match(stdout, /4 sessions/);
});

test('the exported page holds the trace, also when a text closes a script', async () => {
  writeFileSync(join(folder, 'odd.json'), JSON.stringify([{ role: 'user', content: 'say </script><b>$& hi' }]));
  const { code, err } = await eosin('export', 'odd.json', '-o', 'odd.html');
  assert.equal(code, 0, err);
  const html = readFileSync(join(folder, 'odd.html'), 'utf8');
  const data = JSON.parse(/<script type="application\/json" id="trace">(.*?)<\/script>/s.exec(html)![1]!) as { sessions: { turns: { input: string }[] }[] };
  assert.equal(data.sessions[0]!.turns[0]!.input, 'say </script><b>$& hi');
});

test('words are blanked out everywhere', async () => {
  writeFileSync(join(folder, 'words.txt'), 'Halvorsen Freight\n\n');
  const { out } = await eosin('show', run, '--redact', 'words.txt', '--json');
  assert.ok(!/halvorsen/i.test(out));
  assert.match(out, /\[redacted\] cut approvals/);
});

test('mistakes end in a plain sentence and an exit code', async () => {
  for (const [args, text] of [
    [['open'], /needs a file or folder/],
    [['build', 'nowhere'], /nowhere: no such file/],
    [['frob'], /unknown command/],
    [['show', run, '--session', 'nobody'], /no session is called/],
    [['show', run, '--format', 'x'], /unknown format/],
    [['show', run, '--wat'], /Unknown option/],
  ] as const) {
    const { code, err } = await eosin(...args);
    assert.equal(code, 1, args.join(' '));
    assert.match(err, text);
    assert.ok(!err.includes('    at '), err);
  }
});

test('open serves this computer only, and --watch shows new turns', async () => {
  const live = join(folder, 'live.jsonl');
  copyFileSync(run, live);
  const server = spawn(process.execPath, [cli, 'open', live, '--watch', '--port', '0', '--no-browser']);
  try {
    const port = await new Promise<number>((done, fail) => {
      let text = '';
      server.stdout.on('data', d => {
        const found = /localhost:(\d+)/.exec((text += d));
        if (found) done(Number(found[1]));
      });
      server.on('exit', () => fail(new Error(text)));
    });
    assert.match((await ask(port, '/')).body, /eosin-served/);
    assert.equal((await ask(port, '/trace.json', 'evil.example')).status, 403);
    assert.equal((await ask(port, '/../package.json')).status, 404);
    const before = JSON.parse((await ask(port, '/trace.json')).body) as { sessions: unknown[] };
    const event = new Promise<string>((done, fail) => get({ host: '127.0.0.1', port, path: '/events', headers: { host: 'localhost' } }, r => r.on('data', d => String(d).includes('event: trace') && (r.destroy(), done(String(d))))).on('error', fail));
    appendFileSync(live, JSON.stringify({ id: 'late', messages: [{ role: 'user', content: 'One more' }] }) + '\n{"half');
    await event;
    const next = JSON.parse((await ask(port, '/trace.json')).body) as { sessions: unknown[] };
    assert.equal(next.sessions.length, before.sessions.length + 1);
  } finally {
    server.kill();
  }
});
