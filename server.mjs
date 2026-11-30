import http from 'node:http';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { InputError, qualityFormat, encode, fetchVideo, parseRanges, timestamp, videoURL } from './media.mjs';
import { createAuth } from './auth.mjs';

const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
const root = path.resolve(process.env.DATA_DIR || 'data');
const staging = path.join(root, 'work');
const media = path.join(root, 'media');
const catalog = new Map();
const active = new Set();
const port = Number(process.env.PORT || 8888);
const publicOrigin = process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN) : null;
if (publicOrigin && (!['https:', 'http:'].includes(publicOrigin.protocol) ||
    publicOrigin.username || publicOrigin.password || publicOrigin.pathname !== '/' ||
    publicOrigin.search || publicOrigin.hash)) {
  throw new Error('PUBLIC_ORIGIN must be the browser URL with scheme and host, without a path.');
}
const lifetime = 4 * 60 * 60 * 1000;
const auth = createAuth(publicOrigin || new URL('http://localhost:' + port), process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);

function expired(item) {
  return item.expiresAt !== undefined && Date.now() >= item.expiresAt;
}

async function expireAtDeadline(item) {
  const remaining = item.expiresAt - Date.now();
  if (remaining > 0) {
    setTimeout(() => expireAtDeadline(item), Math.min(remaining, lifetime)).unref();
    return;
  }
  // Let a trim accepted before expiry finish reading its source.
  if ([...active].some(id => catalog.get(id)?.sourceId === item.id)) {
    setTimeout(() => expireAtDeadline(item), 1000).unref();
    return;
  }
  const discarded = path.join(staging, 'expired-' + item.id);
  try {
    // Move the entire item first so a restart cannot load a partially deleted record.
    try { await rename(path.join(media, item.id), discarded); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await rm(discarded, { recursive: true, force: true });
    catalog.delete(item.id);
  } catch (error) {
    console.error('Expiry cleanup', item.id, error.message);
    setTimeout(() => expireAtDeadline(item), 10000).unref();
  }
}

await mkdir(media, { recursive: true });
// One server owns this volume. Unpublished jobs from an interrupted run are disposable.
await rm(staging, { recursive: true, force: true });
await mkdir(staging);
for (const entry of await readdir(media, { withFileTypes: true })) {
  if (entry.isDirectory()) {
    const metadata = path.join(media, entry.name, 'item.json');
    const item = JSON.parse(await readFile(metadata, 'utf8'));
    if (item.id !== entry.name) throw new Error('Media folder and item ID disagree.');
    item.expiresAt ??= Math.floor((await stat(metadata)).mtimeMs) + lifetime;
    if (!Number.isSafeInteger(item.expiresAt)) throw new Error('Invalid media expiration time.');
    catalog.set(item.id, item);
    await expireAtDeadline(item);
  }
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new InputError('Send a JSON request.', 415);
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 8192) throw new InputError('Request is too large.', 413);
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw new InputError('Invalid JSON object.');
}
function readyItem(id, ownerId) {
  const item = catalog.get(id);
  if (!item || item.ownerId !== ownerId || item.status !== 'ready' || expired(item)) throw new InputError('Video is unavailable.', 404);
  return item;
}
function newJob(ownerId, title, kind, status = 'processing') {
  if (status === 'processing' && active.size >= 2) throw new InputError('Both processing slots are busy. Try again shortly.', 429);
  const item = { id: randomUUID(), ownerId, title, kind, status, created: new Date().toISOString() };
  if (status === 'processing') active.add(item.id);
  catalog.set(item.id, item);
  return item;
}
async function publish(item, prepare) {
  const work = path.join(staging, item.id);
  const output = path.join(work, 'result');
  try {
    await mkdir(output, { recursive: true });
    const source = await prepare(work);
    if (source.title) item.title = source.title;
    const file = path.join(output, 'video.mp4');
    item.phase = 'Encoding MP4';
    const duration = await encode(source.file, file, source.range);
    const finished = { ...item, duration, bytes: (await stat(file)).size, phase: null, status: 'ready' };
    finished.expiresAt = Date.now() + lifetime;
    await writeFile(path.join(output, 'item.json'), JSON.stringify(finished));
    await rename(output, path.join(media, item.id));
    catalog.set(item.id, finished);
    void expireAtDeadline(finished);
  } catch (error) {
    item.status = 'failed';
    item.error = error.code ? 'The server could not store this video. Check available disk space.' : error.message;
    console.error('Job', item.id, error.message);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(error => console.error('Cleanup:', error.message));
    active.delete(item.id);
  }
}

async function runBatch(jobs, link, format, cookies) {
  for (const item of jobs) {
    active.add(item.id);
    item.status = 'processing';
    item.phase = 'Downloading selected section';
    await publish(item, work => fetchVideo(link, work, item.range, format, cookies));
  }
}
async function serveVideo(req, res, item, attachment) {
  const filename = path.join(media, item.id, 'video.mp4');
  const size = item.bytes;
  const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (attachment) {
    const safe = item.title.replace(/[^\p{L}\p{N} _.-]/gu, '_').slice(0, 100).trim() || 'video';
    headers['Content-Disposition'] = "attachment; filename=\"video.mp4\"; filename*=UTF-8''" + encodeURIComponent(safe.toWellFormed() + '.mp4');
  }
  let start = 0, end = size - 1;
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match && (match[1] || match[2])) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
    } else { start = size; }
    if (start > end || start >= size) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size }); return res.end();
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  }
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(filename, { start, end }), res);
}

const staticFiles = new Map([
  ['/', ['index.html', 'text/html']], ['/app.css', ['app.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']], ['/youtube-url.mjs', ['youtube-url.mjs', 'text/javascript']],
  ['/youtube-preview.mjs', ['youtube-preview.mjs', 'text/javascript']]
]);
async function handle(req, res) {
  const host = req.headers.host || '';
  const ipHost = /^(?:\[([\da-f:]+)\]|([\d.]+))(?::\d+)?$/i.exec(host);
  const allowedIP = process.env.ALLOW_IP_HOSTS === 'true' && ipHost && isIP(ipHost[1] || ipHost[2]);
  const publicHost = publicOrigin && host.toLowerCase() === publicOrigin.host;
  if (!publicHost && !allowedIP && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host))
    throw new InputError('Use the configured Cutroom address.', 403);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com; frame-src https://www.youtube.com; style-src 'self'; media-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  const url = new URL(req.url, 'http://localhost');
  const route = url.pathname;
  res.setHeader('Cache-Control', 'no-store');
  const user = auth.account(req);
  if (req.method === 'GET' && route === '/auth/google') return auth.start(req, res);
  if (req.method === 'GET' && route === '/auth/google/callback') return auth.finish(req, res, url.searchParams);
  if (!user && (route.startsWith('/api/') || route.startsWith('/media/')))
    throw new InputError('Sign in to Cutroom with Google.', 401);
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (route === '/health') return json(res, 200, { status: 'ok' });
    if (route === '/api/account') return json(res, 200, user);
    if (route === '/api/items') return json(res, 200, [...catalog.values()].filter(item => item.ownerId === user.id && !expired(item)).sort((a,b) => b.created.localeCompare(a.created)));
    const asset = /^\/media\/([a-f0-9-]+)$/.exec(route);
    if (asset) return serveVideo(req, res, readyItem(asset[1], user.id), url.searchParams.has('download'));
    const page = staticFiles.get(route);
    if (page) {
      const data = await readFile(path.join(publicDir, route === '/' && !user ? 'login.html' : page[0]));
      res.writeHead(200, { 'Content-Type': page[1] + '; charset=utf-8', 'Content-Length': data.length });
      return res.end(req.method === 'HEAD' ? undefined : data);
    }
  }
  if (req.method === 'POST') {
    const origin = req.headers.origin;
    const directOrigin = !publicHost && origin === 'http://' + host;
    if (req.headers['x-cutroom-request'] !== '1')
      throw new InputError('Submit this request using the Cutroom form.', 403);
    if (origin !== undefined && !directOrigin && origin !== publicOrigin?.origin)
      throw new InputError('Request origin mismatch. Set PUBLIC_ORIGIN to the address shown in your browser and recreate the container.', 403);
    if (route === '/api/logout') return auth.logout(req, res);
    if (route === '/api/import') {
      const input = await body(req);
      if (input.authorized !== true) throw new InputError('Confirm you have permission to download this video.');
      const link = videoURL(input.url);
      const format = qualityFormat(input.quality);
      const cookies = user.id === process.env.YOUTUBE_OWNER_SUB ? process.env.YOUTUBE_COOKIES_FILE : undefined;
      if (input.ranges !== undefined) {
        if (input.fullVideo === true || input.start != null || input.end != null)
          throw new InputError('Choose one import mode.');
        const ranges = parseRanges(input.ranges);
        const created = new Date().toISOString();
        const jobs = ranges.map(({ start, end, label }, i) => {
          const item = newJob(user.id, label, 'Clip', i === 0 ? 'processing' : 'queued');
          Object.assign(item, { range: { start, end }, position: (i + 1) + '/' + ranges.length, created });
          return item;
        });
        void runBatch(jobs, link, format, cookies);
        return json(res, 202, jobs);
      }
      let range;
      if (input.fullVideo !== true) {
        range = { start: timestamp(input.start), end: timestamp(input.end) };
        if (range.end <= range.start) throw new InputError('End time must be later than start time.');
      } else if (input.start != null || input.end != null) {
        throw new InputError('Choose either a time range or a full video.');
      }
      const item = newJob(user.id, range ? 'YouTube clip' : 'YouTube video', range ? 'Clip' : 'YouTube');
      if (range) item.range = range;
      item.phase = range ? 'Downloading selected section' : 'Downloading full video';
      void publish(item, work => fetchVideo(link, work, range, format, cookies));
      return json(res, 202, item);
    }
    if (route === '/api/trim') {
      const input = await body(req);
      const source = readyItem(input.id, user.id);
      const start = timestamp(input.start), end = timestamp(input.end);
      if (end <= start || end > source.duration)
        throw new InputError('End must follow start and fall within the source duration.');
      const item = newJob(user.id, source.title + ' · clip', 'Clip');
      item.sourceId = source.id;
      item.range = { start, end };
      void publish(item, async () => ({ file: path.join(media, source.id, 'video.mp4'), range: item.range }));
      return json(res, 202, item);
    }
  }
  throw new InputError('Page or endpoint not found.', 404);
}

http.createServer((req, res) => {
  handle(req, res).catch(error => {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    if (!error.status) console.error(error);
    json(res, error.status || 500, { error: error.status ? error.message : 'The server could not complete the request.' });
  });
}).listen(port, process.env.HOST || '127.0.0.1', () => console.log('Cutroom listening on port', port));

