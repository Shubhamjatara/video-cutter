import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { createAuth } from '../auth.mjs';

test('proxied Google sign-in uses the configured public callback', () => {
  const site = new URL('https://cutroom.189.72.155.208.sslip.io');
  const auth = createAuth(site, 'client', 'secret');
  function location(forwardedHost) {
    let target;
    auth.start({ headers: { host: '127.0.0.1:8888', 'x-forwarded-host': forwardedHost } }, {
      setHeader() {}, writeHead(status, headers) { assert.equal(status, 303); target = headers.Location; }, end() {}
    });
    return new URL(target);
  }
  const google = location(site.host);
  assert.equal(google.hostname, 'accounts.google.com');
  assert.equal(google.searchParams.get('redirect_uri'), site.origin + '/auth/google/callback');
  assert.equal(location('other.example').href, site.origin + '/auth/google');
});

test('Google sessions isolate media and the owner YouTube cookie file', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'cutroom-access-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = 'f8095056-d762-4fd6-81bf-e9176db23a9b';
  const asset = path.join(root, 'media', id);
  await mkdir(asset, { recursive: true });
  await writeFile(path.join(asset, 'item.json'), JSON.stringify({ id, status: 'ready', ownerId: 'owner',
    bytes: 4, title: 'Fixture', created: new Date().toISOString(), duration: 2 }));
  await writeFile(path.join(asset, 'video.mp4'), 'test');
  const cookieFile = path.join(root, 'source-cookies.txt');
  await writeFile(cookieFile, '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tfixture\n');
  const bootstrap = new URL('./mock-services.mjs', import.meta.url);
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['--import', bootstrap.href, 'server.mjs'], {
    cwd: new URL('../', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', PUBLIC_ORIGIN: origin, DATA_DIR: root,
      GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', YTDLP_BIN: 'fixture-downloader', FFMPEG_BIN: 'fixture-ffmpeg',
      YOUTUBE_OWNER_SUB: 'owner', YOUTUBE_COOKIES_FILE: cookieFile }
  });
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  for (let i = 0; i < 100; i++) {
    if (await fetch(origin + '/health').then(r => r.ok, () => false)) break;
    await pause(50);
  }
  async function login(name) {
    const entry = await fetch(origin + '/auth/google', { redirect: 'manual' });
    const google = new URL(entry.headers.get('location'));
    const cookie = entry.headers.getSetCookie()[0].split(';')[0];
    assert.equal(google.hostname, 'accounts.google.com');
    assert.equal(google.searchParams.get('code_challenge_method'), 'S256');
    const callback = new URL(google.searchParams.get('redirect_uri'));
    callback.searchParams.set('code', name);
    const finish = () => fetch(callback, { headers: { cookie }, redirect: 'manual' });
    assert.equal((await finish()).status, 400);
    callback.searchParams.set('state', google.searchParams.get('state'));
    const result = await finish();
    assert.equal(result.status, 303);
    assert.equal((await finish()).status, 400);
    return result.headers.getSetCookie().find(c => c.startsWith('cutroom-session=')).split(';')[0];
  }
  const get = (route, cookie) => fetch(origin + route, { headers: { cookie } });
  const post = (route, cookie, data) => fetch(origin + route, { method: 'POST', headers: {
    cookie, origin, 'content-type': 'application/json', 'x-cutroom-request': '1'
  }, body: JSON.stringify(data) });
  assert.match(await (await fetch(origin)).text(), /Continue with Google/);
  assert.equal((await fetch(origin + '/media/' + id)).status, 401);
  const owner = await login('owner'), other = await login('other');
  assert.equal((await (await get('/api/items', owner)).json())[0].id, id);
  assert.deepEqual(await (await get('/api/items', other)).json(), []);
  assert.equal((await get('/media/' + id + '?download', other)).status, 404);
  assert.equal(await (await get('/media/' + id, owner)).text(), 'test');
  assert.equal((await post('/api/trim', other, { id, start: '0', end: '1' })).status, 404);
  for (const [session, expectCookies] of [[owner, true], [other, false]]) {
    const result = await post('/api/import', session, { authorized: true, url: 'https://youtu.be/gG9-HCf-2wY',
      quality: '720', start: '0', end: '1' });
    assert.equal(result.status, 202);
    const job = await result.json();
    let status;
    for (let i = 0; i < 100; i++) {
      status = (await (await get('/api/items', session)).json()).find(item => item.id === job.id);
      if (status.status === 'failed') break;
      await pause(20);
    }
    assert.match(status.error, expectCookies ? /still requires verification/ : /VPS owner/);
    const invocation = JSON.parse(await readFile(path.join(root, job.id + '.json')));
    assert.deepEqual(invocation, { section: '*0.000-1.000', cookie: expectCookies ? 'fixture' : null });
  }
  const submitBatch = ranges => post('/api/import', owner, { authorized: true,
    url: 'https://youtu.be/gG9-HCf-2wY', ranges });
  const original = await (await get('/api/items', owner)).json();
  const invalid = await submitBatch('4:25 – 5:15\n5:03 - 5:02');
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /Line 2/);
  assert.deepEqual(await (await get('/api/items', owner)).json(), original);
  const batch = await submitBatch('4:25 – 5:15\n1h 2min 3.125s — 01:03:00:250\n265 to 315');
  assert.equal(batch.status, 202);
  const jobs = await batch.json();
  assert.deepEqual(jobs.map(j => j.status), ['processing', 'queued', 'queued']);
  assert.deepEqual(jobs.map(j => j.position), ['1/3', '2/3', '3/3']);
  let states;
  for (let i = 0; i < 100; i++) {
    const all = await (await get('/api/items', owner)).json();
    states = jobs.map(j => all.find(item => item.id === j.id).status);
    if (states.at(-1) === 'ready') break;
    await pause(20);
  }
  assert.deepEqual(states, ['ready', 'failed', 'ready']);
  assert.deepEqual((await readFile(path.join(root, 'sections.log'), 'utf8')).trim().split('\n').slice(-3),
    ['*265.000-315.000', '*3723.125-3780.250', '*265.000-315.000']);
  assert.equal(await (await get('/media/' + jobs[2].id + '?download', owner)).text(), 'mock encoded video');
  assert.equal((await get('/media/' + jobs[0].id, other)).status, 404);
  const upload = (cookie, bytes) => fetch(origin + '/api/upload?name=summer.mp4', { method: 'POST',
    headers: { cookie, origin, 'x-cutroom-request': '1', 'content-type': 'application/octet-stream' }, body: bytes });
  assert.equal((await upload('', 'video')).status, 401);
  assert.equal((await upload(owner, '')).status, 400);
  const received = await upload(owner, 'video');
  assert.equal(received.status, 202);
  const uploaded = await received.json();
  async function waitReady(item) {
    for (let i = 0; i < 100; i++) {
      const found = (await (await get('/api/items', owner)).json()).find(record => record.id === item.id);
      if (found?.status === 'ready') return found;
      await pause(20);
    }
    assert.fail('Expected a ready ' + item.kind);
  }
  const source = await waitReady(uploaded);
  assert.equal(source.title, 'summer.mp4');
  assert.ok(source.expiresAt > Date.now());
  assert.equal((await get('/media/' + source.id, other)).status, 404);
  const trimUpload = (cookie, selection) => post('/api/trim', cookie, { id: source.id, ...selection });
  assert.equal((await trimUpload(other, { ranges: '1-2' })).status, 404);
  assert.equal((await trimUpload(owner, { ranges: '1-2\n10-51' })).status, 400);
  const single = await trimUpload(owner, { start: '0.250', end: '1.500' });
  assert.equal(single.status, 202);
  await waitReady(await single.json());
  const multiple = await trimUpload(owner, { ranges: '1-2\n3-4' });
  assert.equal(multiple.status, 202);
  for (const job of await multiple.json()) {
    const clip = await waitReady(job);
    assert.equal(clip.sourceId, source.id);
    assert.equal((await get('/media/' + clip.id + '?download', owner)).status, 200);
  }
  const pendingBatch = await submitBatch('90-95\n100-105\n4:25-5:15');
  assert.equal(pendingBatch.status, 202);
  const [running, queued, last] = await pendingBatch.json();
  assert.notEqual(last.batchId, jobs[0].batchId);
  const archivePath = '/api/batches/' + last.batchId + '.zip';
  assert.equal((await get(archivePath, other)).status, 404);
  assert.equal((await get(archivePath, owner)).status, 409);
  for (let i = 0; i < 100; i++) {
    if ((await readFile(path.join(root, 'sections.log'), 'utf8')).includes('*90.000-95.000')) break;
    await pause(20);
  }
  assert.match(await readFile(path.join(root, 'sections.log'), 'utf8'), /90\.000-95\.000/);
  assert.equal((await post('/api/cancel', other, { id: running.id })).status, 404);
  for (const item of [queued, running]) {
    const canceled = await post('/api/cancel', owner, { id: item.id });
    assert.equal(canceled.status, 200);
    assert.equal((await canceled.json()).status, 'canceled');
  }
  await waitReady(last);
  const response = await get(archivePath, owner);
  assert.equal(response.status, 200);
  const check = spawnSync(process.env.ZIP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    ['-c', 'import io,json,sys,zipfile; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); print(json.dumps([[n,z.read(n).decode()] for n in z.namelist()]))'],
    { input: Buffer.from(await response.arrayBuffer()) });
  assert.equal(check.status, 0, check.stderr?.toString());
  assert.deepEqual(JSON.parse(check.stdout), [['clip-003_265-315s.mp4', 'mock encoded video']]);
  const selectedZip = (cookie, ids, site = origin) => fetch(origin + '/api/selection.zip', {
    method: 'POST', headers: { cookie, origin: site }, body: new URLSearchParams(ids.map(value => ['id', value]))
  });
  assert.equal((await selectedZip(other, [last.id])).status, 404);
  assert.equal((await selectedZip(owner, [queued.id])).status, 404);
  assert.equal((await selectedZip(owner, [])).status, 400);
  assert.equal((await selectedZip(owner, [last.id], 'https://other.example')).status, 403);
  const selected = await selectedZip(owner, [jobs[2].id, id, jobs[2].id]);
  assert.equal(selected.status, 200);
  const contents = spawnSync(process.env.ZIP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    ['-c', 'import io,json,sys,zipfile; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); print(json.dumps([[n,z.read(n).decode()] for n in z.namelist()]))'],
    { input: Buffer.from(await selected.arrayBuffer()) });
  assert.equal(contents.status, 0, contents.stderr?.toString());
  assert.deepEqual(JSON.parse(contents.stdout), [['clip-001_265-315s.mp4', 'mock encoded video'], ['clip-002.mp4', 'test']]);
  assert.doesNotMatch(await readFile(path.join(root, 'sections.log'), 'utf8'), /100\.000-105\.000/);
  assert.equal((await post('/api/logout', owner, {})).status, 204);
  assert.equal((await get('/api/items', owner)).status, 401);
});
