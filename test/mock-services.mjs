// Only loaded by the access test child process.
import { syncBuiltinESMExports } from 'node:module';
import processes from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

globalThis.fetch = async (url, options) => {
  if (url === 'https://oauth2.googleapis.com/token') {
    return Response.json({ access_token: options.body.get('code') });
  }
  if (url !== 'https://openidconnect.googleapis.com/v1/userinfo') throw new Error('Unexpected network access');
  const sub = options.headers.Authorization.slice('Bearer '.length);
  return Response.json({ sub, email_verified: true, email: sub + '@example.com' });
};
processes.spawn = (program, args) => {
  if (program !== 'fixture-downloader') throw new Error('Unexpected subprocess');
  const dir = path.dirname(args[args.indexOf('-o') + 1]);
  const cookie = args.includes('--cookies') ? readFileSync(args[args.indexOf('--cookies') + 1], 'utf8').trim().split('\t').pop() : null;
  writeFileSync(path.join(process.env.DATA_DIR, path.basename(dir) + '.json'), JSON.stringify({
    section: args[args.indexOf('--download-sections') + 1], cookie
  }));
  const child = new EventEmitter();
  child.stderr = new PassThrough();
  setImmediate(() => { child.stderr.end("Sign in to confirm you're not a bot"); child.emit('close', 1); });
  return child;
};
syncBuiltinESMExports();
