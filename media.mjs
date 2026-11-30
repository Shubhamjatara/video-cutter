import { spawn } from 'node:child_process';
import { readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { youtubeId } from './public/youtube-url.mjs';

const ffmpeg = process.env.FFMPEG_BIN || 'ffmpeg';
const downloader = process.env.YTDLP_BIN || 'yt-dlp';
export const MAX_BYTES = 512 * 1024 * 1024;

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function timestamp(value) {
  if (typeof value === 'string') {
    const clipTime = /^(\d{2,8}:[0-5]\d:[0-5]\d):(\d{3})$/.exec(value.trim());
    if (clipTime) value = clipTime[1] + '.' + clipTime[2];
  }
  if (typeof value !== 'string' || !/^\d{1,8}(?::[0-5]?\d){0,2}(?:\.\d{1,3})?$/.test(value.trim()))
    throw new InputError('Enter HH:MM:SS:mmm (for example, 00:01:20:250), or seconds.');
  return value.trim().split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0);
}

export function videoURL(value) {
  const id = youtubeId(value);
  if (!id) throw new InputError('Use a YouTube watch, Shorts, or youtu.be link to a single video.');
  return 'https://www.youtube.com/watch?v=' + id;
}

function rangeTime(text) {
  // Unit labels allow omitted components, for example "1 hr 5 sec".
  const units = /^(?:(\d{1,8})\s*(?:h|hrs?|hours?)\s*)?(?:(\d{1,8})\s*(?:m|mins?|minutes?)\s*)?(?:(\d{1,8}(?:\.\d{1,3})?)\s*(?:s|secs?|seconds?))?$/i;
  const match = units.exec(text);
  if (match && text) return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
  return timestamp(text.replace(/^(\d):(?=\d\d:\d\d:\d{3}$)/, '0$1:'));
}

export function parseRanges(text) {
  if (typeof text !== 'string') throw new InputError('Paste one start and end time per line.');
  const ranges = [];
  for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
    if (!line.trim()) continue;
    const parts = line.trim().split(/\s*(?:[-–—]|\bto\b)\s*/i);
    let start, end;
    try {
      if (parts.length !== 2) throw new Error();
      start = rangeTime(parts[0]);
      end = rangeTime(parts[1]);
    } catch { throw new InputError('Line ' + (index + 1) + ': use a range such as 4:25 – 5:15 or 1 hr 2 min – 1 hr 3 min.'); }
    if (end <= start) throw new InputError('Line ' + (index + 1) + ': end time must be later than start time.');
    ranges.push({ start, end, label: parts.join(' – ') });
  }
  if (!ranges.length) throw new InputError('Paste at least one time range.');
  return ranges;
}

function run(program, args, failure, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    // A separate Linux process group lets a timeout stop helper processes too.
    const grouped = process.platform !== 'win32';
    const child = spawn(program, args, { shell: false, windowsHide: true, detached: grouped,
      stdio: ['ignore', 'ignore', 'pipe'] });
    let timedOut = false;
    const stop = () => {
      if (grouped && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      } else if (child.pid && process.platform === 'win32') {
        spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          .on('error', () => child.kill());
      } else child.kill();
    };
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => { timedOut = true; stop(); }, 3600000);
    let log = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { log = (log + chunk).slice(-8192); });
    child.on('error', error => {
      clearTimeout(timer);
      reject(new Error(error.code === 'ENOENT' ? program + ' is missing on the server.' : failure));
    });
    child.on('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) return reject(signal.reason);
      if (timedOut) return reject(new Error('Processing exceeded the one-hour time limit.'));
      if (code !== 0) {
        let message = failure;
        if (program === downloader) {
          if (/sign in to confirm you.{1,3}re not a bot/i.test(log))
            message = args.includes('--cookies')
              ? 'YouTube still requires verification. Open YouTube in your browser, complete the check, then refresh the owner cookie file on the VPS.'
              : 'YouTube requires verification for this server. The VPS owner can connect an authorized YouTube session for their own clips. See README.';
          else if (/\b403\s+Forbidden\b/i.test(log))
            message = 'YouTube refused access to the media stream (HTTP 403). The clip could not be downloaded.';
          // Downloader stderr can contain signed media URLs, even in a truncated line.
          console.error('yt-dlp exited', code, message);
        } else {
          console.error(program, 'exited', code, log.slice(-1000));
        }
        return reject(new Error(message));
      }
      resolve(log);
    });
  });
}

export function qualityFormat(quality = '1080') {
  if (quality === 'best') return 'bv*+ba/b';
  if (!['144', '240', '360', '480', '720', '1080', '1440', '2160'].includes(quality))
    throw new InputError('Choose a supported download quality.');
  // Shorts use the width as their resolution label (e.g. 720 × 1280).
  const portrait = '[aspect_ratio<1][width<=' + quality + ']';
  const height = '[height<=' + quality + ']';
  return '(bv*' + portrait + '/bv*' + height + ')+ba/b' + portrait + '/b' + height;
}

export async function fetchVideo(url, dir, range, format, cookieSource, signal) {
  const filter = ['!is_live', '!is_upcoming'];
  if (range) filter.push('duration >= ' + range.end.toFixed(3));
  const downloadArgs = range
    ? ['--download-sections', '*' + range.start.toFixed(3) + '-' + range.end.toFixed(3), '--force-keyframes-at-cuts']
    : ['--max-filesize', String(MAX_BYTES)];
  const args = ['--ignore-config', '--no-playlist', '--no-progress', '--no-simulate',
    '--js-runtimes', 'node', '--socket-timeout', '30', '--retries', '2', '--no-cache-dir',
    '--match-filter', filter.join(' & '), ...downloadArgs,
    ...(process.env.FFMPEG_BIN ? ['--ffmpeg-location', ffmpeg] : []),
    '-S', 'res', '-f', format, '--merge-output-format', 'mkv',
    '--write-info-json', '-o', path.join(dir, 'source.%(ext)s'), '--', url];
  let jar;
  if (cookieSource) {
    let lines;
    try {
      lines = (await readFile(cookieSource, 'utf8')).split(/\r?\n/).filter(line => {
        const fields = line.replace(/^#HttpOnly_/, '').split('\t');
        return fields.length === 7 && /^(?:\.?youtube\.com|\.?[a-z0-9.-]+\.youtube\.com)$/i.test(fields[0]);
      });
    } catch { throw new Error('Cannot read the owner YouTube cookie file. Check the VPS secret mount and file permissions.'); }
    if (!lines.length) throw new Error('The owner cookie file needs youtube.com cookies in Netscape format.');
    jar = path.join(dir, 'youtube-cookies.txt');
    await writeFile(jar, '# Netscape HTTP Cookie File\n' + lines.join('\n') + '\n', { mode: 0o600, flag: 'wx' });
    args.unshift('--cookies', jar);
  }
  try {
    await run(downloader, args, 'Download failed. Check that the video is available from this network.', signal);
  } finally {
    if (jar) await unlink(jar);
  }
  const filename = (await readdir(dir)).find(name => /^source\.(mp4|mkv|webm|mov|flv|3gp)$/.test(name));
  if (!filename) throw new Error(range
    ? 'Section unavailable. Check the start and end times against the on-demand video duration.'
    : 'No downloadable video within the 512 MiB limit. Live streams are unsupported.');
  const file = path.join(dir, filename);
  if ((await stat(file)).size > MAX_BYTES) throw new Error('The downloaded source exceeds 512 MiB.');
  const info = JSON.parse(await readFile(path.join(dir, 'source.info.json'), 'utf8'));
  const title = String(info.title || 'YouTube video').slice(0, 200);
  return { file, title: range ? title + ' [' + range.start + '–' + range.end + 's]' : title };
}

export async function encode(file, destination, range, signal) {
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
    '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm,avi,flv,mpeg,mpegts,asf,ogg'];
  if (range) args.push('-ss', range.start.toFixed(3));
  args.push('-i', file);
  if (range) args.push('-t', (range.end - range.start).toFixed(3));
  args.push('-map', '0:V:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-preset', 'veryfast',
    '-threads', '2', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
    '-movflags', '+faststart', destination);
  await run(ffmpeg, args, 'FFmpeg could not read or convert this video. Try a different source file.', signal);
  // Probe the normalized MP4 header. FFmpeg reports its presentation duration in centiseconds.
  const header = await run(ffmpeg, ['-hide_banner', '-nostdin', '-i', destination,
    '-map_metadata', '-1', '-f', 'ffmetadata', '-'], 'Could not read the exported duration.', signal);
  const match = /Duration:\s*(\d+:\d{2}:\d{2}\.\d+)/.exec(header);
  if (!match) throw new Error('The exported video has no readable duration.');
  const duration = timestamp(match[1]);
  if (duration <= 0) throw new Error('This selection is shorter than one playable frame.');
  return duration;
}

