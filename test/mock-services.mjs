// Only loaded by the access test child process.
import { syncBuiltinESMExports } from 'node:module';
import processes from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

globalThis.fetch = async (url, options) => {
  if (url === 'https://oauth2.googleapis.com/token') {
    return Response.json({ access_token: options.body.get('code') });
  }
  if (url !== 'https://openidconnect.googleapis.com/v1/userinfo') throw new Error('Unexpected network access');
  const sub = options.headers.Authorization.slice('Bearer '.length);
  return Response.json({ sub, email_verified: true, email: sub + '@example.com' });
};
const nativeSpawn = processes.spawn;
processes.spawn = (program, args, options) => {
  if (args[0]?.endsWith('batch_zip.py')) return nativeSpawn(program, args, options);
  const child = new EventEmitter();
  child.stderr = new PassThrough();
  const finish = (message, code) => {
    setImmediate(() => { child.stderr.end(message); child.emit('close', code); });
    return child;
  };
  if (program === 'fixture-ffmpeg') {
    if (args.at(-1) === '-') return finish('Duration: 00:00:50.00', 0);
    writeFileSync(args.at(-1), 'mock encoded video');
    return finish('', 0);
  }
  if (program !== 'fixture-downloader') throw new Error('Unexpected subprocess');
  const dir = path.dirname(args[args.indexOf('-o') + 1]);
  const cookie = args.includes('--cookies') ? readFileSync(args[args.indexOf('--cookies') + 1], 'utf8').trim().split('\t').pop() : null;
  writeFileSync(path.join(process.env.DATA_DIR, path.basename(dir) + '.json'), JSON.stringify({
    section: args[args.indexOf('--download-sections') + 1], cookie
  }));
  const section = args[args.indexOf('--download-sections') + 1];
  appendFileSync(path.join(process.env.DATA_DIR, 'sections.log'), section + '\n');
  if (section === '*90.000-95.000') {
    child.kill = () => { child.stderr.end(); setImmediate(() => child.emit('close', 1)); };
    return child;
  }
  if (section === '*265.000-315.000') {
    writeFileSync(path.join(dir, 'source.mp4'), 'mock section');
    writeFileSync(path.join(dir, 'source.info.json'), JSON.stringify({ title: 'Fixture video' }));
    return finish('', 0);
  }
  return finish("Sign in to confirm you're not a bot", 1);
};
syncBuiltinESMExports();
