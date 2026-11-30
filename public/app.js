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
const checkedIds = new Set();
const binTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

function syncChecks() {
  for (const group of el('items').children) {
    const available = group.querySelectorAll('input[name="id"]:enabled');
    let count = 0;
    for (const box of available) {
      box.checked = checkedIds.has(box.value);
      if (box.checked) count++;
    }
    const all = group.querySelector('.groupCheck');
    all.disabled = !available.length;
    all.checked = !!count && count === available.length;
    all.indeterminate = count > 0 && count < available.length;
  }
  el('zipForm').hidden = !checkedIds.size;
  el('zipSelected').textContent = 'Download selected ZIP (' + checkedIds.size + ')';
}

function newBinGroup(entry) {
  const group = document.createElement('section'), header = document.createElement('div');
  const title = document.createElement('h3'), label = document.createElement('label');
  const all = document.createElement('input'), list = document.createElement('ul');
  const date = new Date(entry.created);
  title.textContent = binTime.format(date);
  all.type = 'checkbox'; all.className = 'groupCheck';
  all.setAttribute('aria-label', 'Select all finished videos from ' + title.textContent);
  all.onchange = () => {
    for (const box of list.querySelectorAll('input[name="id"]:enabled')) {
      if (all.checked) checkedIds.add(box.value);
      else checkedIds.delete(box.value);
    }
    syncChecks();
  };
  header.className = 'binGroupHeader';
  label.append(all, 'Select all'); header.append(title, label); group.append(header, list);
  el('items').append(group);
  return list;
}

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
    const available = new Set(items.filter(entry => entry.status === 'ready').map(entry => entry.id));
    for (const id of checkedIds) if (!available.has(id)) checkedIds.delete(id);
    const groups = new Map();
    for (const entry of items) {
      const key = entry.batchId || (entry.position ? 'legacy-' + entry.created : entry.id);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    }
    for (const members of groups.values()) {
      const list = newBinGroup(members[0]);
      members.sort((a, b) => (parseInt(a.position) || 0) - (parseInt(b.position) || 0));
      for (const entry of members) {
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
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox'; checkbox.name = 'id'; checkbox.value = entry.id;
      checkbox.setAttribute('form', 'zipForm');
      checkbox.setAttribute('aria-label', 'Include ' + entry.title + ' in ZIP');
      checkbox.disabled = entry.status !== 'ready';
      checkbox.onchange = () => {
        if (checkbox.checked) checkedIds.add(entry.id);
        else checkedIds.delete(entry.id);
        syncChecks();
      };
      detail.append(title, meta); btn.append(icon, detail); li.append(checkbox, btn); list.append(li);
      if (entry.status === 'queued' || (entry.status === 'processing' &&
          !['Uploading video', 'Finalizing MP4'].includes(entry.phase))) {
        const cancel = document.createElement('button');
        cancel.type = 'button'; cancel.className = 'set';
        cancel.textContent = 'Cancel'; cancel.setAttribute('aria-label', 'Cancel ' + entry.title);
        cancel.onclick = async () => {
          cancel.disabled = true;
          try { await post('/api/cancel', { id: entry.id }); }
          catch (error) { el('editMessage').textContent = error.message; await refresh(); cancel.disabled = false; }
        };
        li.append(cancel);
      }
      }
    }
    syncChecks();
    el('count').textContent = String(items.length);
    el('emptyBin').hidden = items.length > 0;
  }
  const group = item?.batchId ? items.filter(entry => entry.batchId === item.batchId) : [];
  const readyCount = group.filter(entry => entry.status === 'ready').length;
  const archive = el('batchDownload');
  archive.hidden = !readyCount || group.some(entry => ['queued', 'processing'].includes(entry.status));
  if (!archive.hidden) {
    archive.href = '/api/batches/' + item.batchId + '.zip';
    archive.textContent = 'Download batch ZIP (' + readyCount + (readyCount === 1 ? ' clip)' : ' clips)');
  } else archive.removeAttribute('href');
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
    if (item?.status === 'canceled') {
      el('monitorTitle').textContent = 'Canceled';
      el('monitorHelp').textContent = '';
    }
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
  const upload = body instanceof File;
  const res = await fetch(url, { method: 'POST', headers: {
    'X-Cutroom-Request': '1', 'Content-Type': upload ? 'application/octet-stream' : 'application/json'
  }, body: upload ? body : JSON.stringify(body) });
  if (res.status === 413) throw new Error(upload ? 'The upload exceeds the server file size limit.' : 'The submitted request is too large.');
  if (!res.headers.get('content-type')?.includes('application/json')) throw new Error('The server could not accept this request (HTTP ' + res.status + ').');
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
function syncSource() {
  const local = el('sourceType').value === 'computer';
  el('linkForm').hidden = local;
  el('importMessage').hidden = local;
  el('uploadForm').hidden = !local;
  if (local) youtubePreview.pause();
}
el('sourceType').onchange = syncSource;
syncSource();
el('uploadForm').onsubmit = async event => {
  event.preventDefault();
  const file = el('uploadFile').files[0];
  const message = el('uploadMessage');
  if (!file || !file.size || file.size > 512 * 1024 * 1024) {
    message.textContent = 'Choose a nonempty video of 512 MiB or less.';
    return;
  }
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  message.textContent = 'Uploading ' + file.name + '… Keep this tab open until the upload finishes.';
  try {
    await post('/api/upload?name=' + encodeURIComponent(file.name), file);
    message.textContent = 'Upload received. When the preview is ready, choose your cut points below.';
  } catch (error) { message.textContent = error.message; }
  finally { button.disabled = false; }
};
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
function syncTrimMode() {
  const batch = el('trimMode').value === 'batch';
  el('trimSingle').hidden = el('start').disabled = el('end').disabled = el('singleHint').hidden = batch;
  el('trimBatch').hidden = el('trimRanges').disabled = !batch;
  el('export').textContent = batch ? 'Proceed with clips' : 'Export clip';
}
el('trimMode').onchange = syncTrimMode;
syncTrimMode();
el('trimForm').onsubmit = async event => {
  event.preventDefault();
  if (exporting) return;
  exporting = true; el('export').disabled = true; el('editMessage').textContent = '';
  try {
    const selection = el('trimMode').value === 'batch' ? { ranges: el('trimRanges').value } :
      { start: el('start').value, end: el('end').value };
    await post('/api/trim', { id: selectedId, ...selection });
  }
  catch (error) { el('editMessage').textContent = error.message; }
  finally { exporting = false; el('export').disabled = false; }
};
async function poll() {
  await refresh();
  setTimeout(poll, items.some(item => item.status === 'processing') ? 700 : 2500);
}
void poll();

