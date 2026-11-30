import { setupYouTubePreview } from './youtube-preview.mjs';
const el = id => document.getElementById(id);
const video = el('video');
async function loadAccount() {
  const response = await fetch('/api/account');
  if (response.status === 401) return location.replace('/');
  if (!response.ok) throw new Error('Account unavailable');
  const account = await response.json();
  el('accountEmail').textContent = account.email;
  el('accountId').textContent = account.id;
}
void loadAccount().catch(() => { el('accountEmail').textContent = 'Account details unavailable'; });
el('logout').onclick = async () => {
  try {
    const response = await fetch('/api/logout', { method: 'POST', headers: { 'X-Cutroom-Request': '1' } });
    if (response.ok || response.status === 401) return location.replace('/');
  } catch {}
  el('accountEmail').textContent = 'Could not sign out. Try again.';
};
let items = [], selectedId = null, rendered = '', lastList = '';
let refreshVersion = 0, exporting = false;

function clock(seconds, clipInput = false) {
  const ms = Math.round(seconds * 1000);
  const pad = n => String(n).padStart(2, '0');
  const hours = Math.floor(ms / 3600000);
  return (hours || clipInput ? pad(hours) + ':' : '') + pad(Math.floor(ms / 60000) % 60) + ':' +
    pad(Math.floor(ms / 1000) % 60) + (clipInput ? ':' : '.') + String(ms % 1000).padStart(3, '0');
}
const youtubePreview = setupYouTubePreview(seconds => clock(seconds, true));
video.addEventListener('play', () => youtubePreview.pause());
function current() { return items.find(item => item.id === selectedId); }
function showExpiry() {
  const deadline = current()?.expiresAt;
  const label = el('expiry');
  label.hidden = !deadline;
  if (deadline) {
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    label.textContent = seconds ? 'Auto-deletes in ' + time.map(n => String(n).padStart(2, '0')).join(':') : 'Expired';
  }
}
setInterval(showExpiry, 1000);
function choose(id) {
  selectedId = id;
  el('editMessage').textContent = '';
  draw();
}
function draw() {
  const item = current();
  const listKey = JSON.stringify([items, selectedId]);
  if (listKey !== lastList) {
    lastList = listKey;
    el('items').replaceChildren();
    for (const entry of items) {
      const li = document.createElement('li'), btn = document.createElement('button');
      const icon = document.createElement('span'), detail = document.createElement('span');
      const title = document.createElement('strong'), meta = document.createElement('small');
      icon.textContent = entry.kind === 'Clip' ? '✂' : '▷';
      icon.className = 'itemIcon'; icon.setAttribute('aria-hidden', 'true');
      detail.className = 'itemText';
      title.textContent = (entry.position ? entry.position + ' · ' : '') + entry.title;
      meta.textContent = entry.kind + ' · ' + (entry.status === 'ready' ? clock(entry.duration) : entry.status);
      btn.className = 'item'; btn.setAttribute('aria-current', String(entry.id === selectedId));
      btn.addEventListener('click', () => choose(entry.id));
      detail.append(title, meta); btn.append(icon, detail); li.append(btn); el('items').append(li);
    }
    el('count').textContent = String(items.length);
    el('emptyBin').hidden = items.length > 0;
  }
  const key = JSON.stringify(item || null);
  if (key === rendered) return;
  rendered = key;
  showExpiry();
  const ready = item?.status === 'ready';
  if (video.hasAttribute('src')) { video.pause(); video.removeAttribute('src'); video.load(); }
  video.hidden = !ready; el('placeholder').hidden = ready;
  el('trimFields').disabled = !ready;
  el('download').hidden = !ready;
  el('assetTitle').textContent = item?.title || 'Preview';
  el('details').textContent = ready ? item.kind + ' · ' + clock(item.duration) + ' · ' +
    (item.bytes / 1048576).toFixed(2) + ' MiB' : (item?.phase || (item ? item.status : 'No source loaded'));
  el('start').value = '00:00.000'; el('end').value = ready ? clock(item.duration) : '';
  if (ready) {
    video.src = '/media/' + item.id;
    el('download').href = video.src + '?download';
  } else {
    el('monitorTitle').textContent = item ? (item.status === 'failed' ? 'Processing failed' : 'Processing video…') : 'No video selected';
    el('monitorHelp').textContent = item?.error || item?.phase || (item ? 'Preparing your video.' : 'Import a video to start editing.');
  }
}

async function refresh() {
  const version = ++refreshVersion;
  try {
    const response = await fetch('/api/items', { cache: 'no-store' });
    if (response.status === 401) return location.replace('/');
    if (!response.ok) throw new Error('Offline');
    const incoming = await response.json();
    if (version !== refreshVersion) return;
    items = incoming;
    if (!current()) selectedId = items[0]?.id;
    el('connection').textContent = 'Local server online';
    el('connection').parentElement.classList.add('online');
    draw();
  } catch {
    if (version !== refreshVersion) return;
    el('connection').textContent = 'Server unavailable';
    el('connection').parentElement.classList.remove('online');
  }
}
async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: {
    'X-Cutroom-Request': '1', 'Content-Type': 'application/json'
  }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed.');
  ++refreshVersion;
  const added = Array.isArray(data) ? data : [data];
  const ids = new Set(added.map(item => item.id));
  items = [...added, ...items.filter(item => !ids.has(item.id))];
  choose(added[0].id);
  await refresh();
  return added.length;
}
function syncImportRange() {
  const mode = el('importMode').value;
  el('importRange').hidden = el('clipStart').disabled = el('clipEnd').disabled = mode !== 'single';
  el('batchRange').hidden = el('ranges').disabled = mode !== 'batch';
  el('importAction').textContent = { single: 'Get clip', full: 'Get full video', batch: 'Proceed with clips' }[mode];
}
el('importMode').onchange = syncImportRange;
syncImportRange();
el('linkForm').onsubmit = async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button.primary');
  button.disabled = true;
  el('importMessage').textContent = 'Starting import…';
  try {
    const mode = el('importMode').value;
    const selection = { single: { start: el('clipStart').value, end: el('clipEnd').value },
      full: { fullVideo: true }, batch: { ranges: el('ranges').value } }[mode];
    const count = await post('/api/import', { url: el('url').value, authorized: el('authorized').checked,
      quality: el('quality').value, ...selection });
    youtubePreview.pause();
    el('importMessage').textContent = mode === 'batch' ? count + ' submitted. Follow each clip in the media bin.' : '';
  } catch (error) { el('importMessage').textContent = error.message; }
  finally { button.disabled = false; }
};
for (const [button, field] of [['setStart','start'], ['setEnd','end']]) {
  el(button).onclick = () => { el(field).value = clock(Math.min(video.currentTime, current().duration)); };
}
el('trimForm').onsubmit = async event => {
  event.preventDefault();
  if (exporting) return;
  exporting = true; el('export').disabled = true; el('editMessage').textContent = '';
  try { await post('/api/trim', { id: selectedId, start: el('start').value, end: el('end').value }); }
  catch (error) { el('editMessage').textContent = error.message; }
  finally { exporting = false; el('export').disabled = false; }
};
async function poll() {
  await refresh();
  setTimeout(poll, items.some(item => item.status === 'processing') ? 700 : 2500);
}
void poll();

