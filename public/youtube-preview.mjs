import { youtubeId } from './youtube-url.mjs';

let apiRequest;
function loadPlayerApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiRequest) return apiRequest;
  apiRequest = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      apiRequest = undefined;
      reject(new Error('YouTube player controls could not load.'));
    };
    const timer = setTimeout(fail, 15000);
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      resolve(window.YT);
    };
    script.onerror = fail;
    script.src = 'https://www.youtube.com/iframe_api';
    document.head.append(script);
  });
  return apiRequest;
}

export function setupYouTubePreview(clock) {
  const el = id => document.getElementById(id);
  let mountedId = null, markedSource = null, player, timer;
  const setMarkers = enabled => {
    el('markStart').disabled = el('markEnd').disabled = !enabled;
  };
  async function update() {
    const source = youtubeId(el('url').value);
    if (markedSource && source !== markedSource) {
      el('clipStart').value = clock(0);
      el('clipEnd').value = '';
    }
    markedSource = source;
    const id = source;
    if (id === mountedId) return;
    mountedId = id;
    clearTimeout(timer);
    player?.destroy();
    player = undefined;
    setMarkers(false);
    el('youtubeFrame').replaceChildren();
    el('youtubePreview').hidden = !id;
    if (!id) return;

    const frame = document.createElement('iframe');
    frame.title = 'YouTube source video';
    frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
    frame.allowFullscreen = true;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    const params = new URLSearchParams({ enablejsapi: '1', playsinline: '1', origin: location.origin });
    frame.src = 'https://www.youtube.com/embed/' + id + '?' + params;
    el('youtubeFrame').append(frame);
    const help = el('previewHelp');
    help.textContent = 'Loading YouTube preview…';
    const unavailable = () => {
      if (!frame.isConnected) return;
      clearTimeout(timer);
      setMarkers(false);
      help.textContent = 'Preview controls are unavailable. You can still enter both timestamps manually.';
    };
    timer = setTimeout(unavailable, 18000);
    try {
      const api = await loadPlayerApi();
      if (!frame.isConnected) return;
      player = new api.Player(frame, { events: {
        onReady() {
          if (!frame.isConnected) return;
          clearTimeout(timer);
          setMarkers(true);
          help.textContent = 'Seek to each cut point, then mark the start and end.';
        },
        onError: unavailable
      } });
    } catch { unavailable(); }
  }
  for (const [button, field] of [['markStart', 'clipStart'], ['markEnd', 'clipEnd']]) {
    el(button).onclick = () => {
      if (!player || youtubeId(player.getVideoUrl()) !== mountedId) {
        el('previewHelp').textContent = 'Play the linked video before marking a cut point.';
        return;
      }
      const seconds = player.getCurrentTime();
      if (Number.isFinite(seconds) && seconds >= 0) el(field).value = clock(seconds);
    };
  }
  el('url').addEventListener('input', update);
  void update();
  return { pause() { player?.pauseVideo?.(); } };
}
