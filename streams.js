// streams.js – Stream-Tab der Filmkarte
// 1. Datenabruf: alle aktiven Addons parallel fragen (mit Ladezustand, Zeitlimit, Fehlern)
// 2. UI: Stream-Liste pro Addon
// 3. onStreamSelect(stream): leitet die Auswahl weiter (interner Player, externe Links, eigener Platzhalter)
// Addons folgen dem Stremio-Standard: {basis}/manifest.json und {basis}/stream/{type}/{id}.json
(function () {
  const ADDON_KEY = 'movieplot-addons-v1';
  const TIMEOUT_MS = 8000;
  const HLS_SRC = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';

  const tr = (key, vars) => {
    const api = globalThis.I18n;
    if (!api || typeof key !== 'string') return key;
    return api.any ? api.any(key, vars) : api.t(key, vars);
  };

  function node(tag, cls, text) {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text != null) item.textContent = tr(text);
    return item;
  }

  // ---------- Addons (vorerst lokal gespeichert; später Supabase-Tabelle user_addons) ----------

  function readAddons() {
    try {
      const list = JSON.parse(localStorage.getItem(ADDON_KEY) || '[]');
      return Array.isArray(list) ? list.filter((item) => item && item.base) : [];
    } catch {
      return [];
    }
  }

  function writeAddons(list) {
    try {
      localStorage.setItem(ADDON_KEY, JSON.stringify(list));
    } catch {
      /* private mode can refuse storage */
    }
  }

  function baseOf(url) {
    return String(url || '').trim()
      .replace(/^stremio:\/\//i, 'https://')
      .replace(/\/manifest\.json(\?.*)?$/i, '')
      .replace(/\/+$/, '');
  }

  async function addAddon(url) {
    const base = baseOf(url);
    if (!/^https?:\/\//i.test(base)) throw new Error('Invalid addon address');
    const response = await fetch(`${base}/manifest.json`);
    if (!response.ok) throw new Error('Addon not reachable');
    const manifest = await response.json();
    if (!manifest || !manifest.id || !manifest.name) throw new Error('Not a valid addon manifest');
    const list = readAddons().filter((item) => item.base !== base);
    list.push({ base, id: manifest.id, name: manifest.name, logo: manifest.logo || '', manifest, enabled: true });
    writeAddons(list);
    return list;
  }

  function removeAddon(url) {
    const base = baseOf(url);
    writeAddons(readAddons().filter((item) => item.base !== base));
  }

  function activeAddons() {
    return readAddons().filter((item) => item.enabled !== false);
  }

  function hasAddons() {
    return activeAddons().length > 0;
  }

  // Liefert dieses Addon Streams für diesen Typ und diese ID?
  function servesStreams(addon, type, id) {
    const manifest = addon.manifest || {};
    const resources = Array.isArray(manifest.resources) ? manifest.resources : [];
    const prefixOk = (prefixes) => !Array.isArray(prefixes) || !prefixes.length || prefixes.some((prefix) => String(id).startsWith(prefix));
    return resources.some((resource) => {
      if (resource === 'stream') {
        const types = Array.isArray(manifest.types) ? manifest.types : [];
        return (!types.length || types.includes(type)) && prefixOk(manifest.idPrefixes);
      }
      if (resource && resource.name === 'stream') {
        const types = Array.isArray(resource.types) ? resource.types : manifest.types || [];
        return (!types.length || types.includes(type)) && prefixOk(resource.idPrefixes || manifest.idPrefixes);
      }
      return false;
    });
  }

  // ---------- Normalisieren ----------

  function formatOf(url, hints) {
    const name = String((hints && hints.filename) || url || '').toLowerCase().split('?')[0];
    if (name.endsWith('.m3u8')) return 'hls';
    if (name.endsWith('.mp4') || name.endsWith('.m4v')) return 'mp4';
    if (name.endsWith('.webm')) return 'webm';
    return 'other';
  }

  // Stremio-Stream → interner Eintrag. Unterstützt: url, externalUrl, ytId.
  function normalizeStream(raw, addon) {
    if (!raw || typeof raw !== 'object') return null;
    const hints = raw.behaviorHints || {};
    const lines = String(raw.description || raw.title || '').split('\n').map((line) => line.trim()).filter(Boolean);
    const base = {
      addonId: addon.id,
      addonName: addon.name,
      label: String(raw.name || addon.name || '').replace(/\n+/g, ' ').trim(),
      details: lines,
      subtitles: Array.isArray(raw.subtitles) ? raw.subtitles : [],
      raw,
    };
    if (raw.ytId) return { ...base, kind: 'youtube', url: `https://www.youtube.com/watch?v=${encodeURIComponent(raw.ytId)}`, format: 'other' };
    if (raw.externalUrl) return { ...base, kind: 'external', url: String(raw.externalUrl), format: 'other' };
    if (raw.url) {
      return {
        ...base,
        kind: 'direct',
        url: String(raw.url),
        format: formatOf(raw.url, hints),
        notWebReady: Boolean(hints.notWebReady),
        needsHeaders: Boolean(hints.proxyHeaders),
      };
    }
    return null;
  }

  // ---------- 1. Datenabruf ----------

  async function fetchAddonStreams(addon, type, id, outer) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const stop = () => controller.abort();
    if (outer) outer.addEventListener('abort', stop);
    try {
      const response = await fetch(`${addon.base}/stream/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const streams = (Array.isArray(data && data.streams) ? data.streams : [])
        .map((raw) => normalizeStream(raw, addon))
        .filter(Boolean);
      return { addon, status: streams.length ? 'done' : 'empty', streams };
    } catch (error) {
      const timedOut = error && error.name === 'AbortError' && !(outer && outer.aborted);
      return { addon, status: 'error', streams: [], error: timedOut ? 'timeout' : String(error && error.message || error) };
    } finally {
      clearTimeout(timer);
      if (outer) outer.removeEventListener('abort', stop);
    }
  }

  // Fragt alle passenden Addons parallel. onUpdate(results) läuft nach jeder Antwort.
  function fetchAllStreams(type, id, onUpdate) {
    const controller = new AbortController();
    const addons = activeAddons().filter((addon) => servesStreams(addon, type, id));
    const results = addons.map((addon) => ({ addon, status: 'loading', streams: [] }));
    if (onUpdate) onUpdate(results.slice());
    const jobs = addons.map((addon, index) => fetchAddonStreams(addon, type, id, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      results[index] = result;
      if (onUpdate) onUpdate(results.slice());
    }));
    return {
      done: Promise.all(jobs).then(() => results.slice()),
      cancel: () => controller.abort(),
    };
  }

  // ---------- 3. Auswahl weiterleiten ----------

  function playsInBrowser(stream) {
    if (stream.kind !== 'direct' || stream.notWebReady || stream.needsHeaders) return false;
    if (location.protocol === 'https:' && /^http:\/\//i.test(stream.url)) return false;
    if (stream.format === 'mp4' || stream.format === 'webm') return true;
    return stream.format === 'hls';
  }

  function onStreamSelect(stream) {
    if (!stream) return;
    if (stream.kind === 'youtube' || stream.kind === 'external') {
      window.open(stream.url, '_blank', 'noopener');
      return;
    }
    if (playsInBrowser(stream)) {
      openPlayer(stream);
      return;
    }
    // TODO: Custom Routing
    // Hier kommt die eigene Weiterleitung für alles hin, was der Browser nicht selbst abspielt
    // (z. B. MKV, http-Adressen, Streams mit eigenen Headern): Übergabe an Player-Apps usw.
    // Bis dahin: Adresse in die Zwischenablage kopieren.
    copyLink(stream);
  }

  function copyLink(stream) {
    const done = () => toast('Link copied');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(stream.url).then(done, () => window.prompt(tr('Copy link'), stream.url));
    else window.prompt(tr('Copy link'), stream.url);
  }

  function toast(text) {
    const note = node('div', 'stream-toast', text);
    document.body.append(note);
    setTimeout(() => note.classList.add('is-gone'), 1400);
    setTimeout(() => note.remove(), 1900);
  }

  // ---------- Interner Player (MP4/WebM direkt, HLS nativ oder mit hls.js) ----------

  let hlsLoad = null;
  function loadHls() {
    if (globalThis.Hls) return Promise.resolve(globalThis.Hls);
    if (!hlsLoad) {
      hlsLoad = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = HLS_SRC;
        script.onload = () => resolve(globalThis.Hls);
        script.onerror = () => {
          hlsLoad = null;
          reject(new Error('hls.js'));
        };
        document.head.append(script);
      });
    }
    return hlsLoad;
  }

  function openPlayer(stream) {
    const layer = node('div', 'stream-player');
    const bar = node('div', 'stream-player-bar');
    const title = node('div', 'stream-player-title');
    title.textContent = stream.label || stream.addonName || '';
    const close = node('button', 'stream-player-close');
    close.type = 'button';
    close.setAttribute('aria-label', tr('Close'));
    close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    bar.append(title, close);
    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.autoplay = true;
    video.setAttribute('playsinline', '');
    const fail = node('div', 'stream-player-fail');
    fail.hidden = true;
    layer.append(bar, video, fail);
    document.body.append(layer);
    document.documentElement.classList.add('is-playing');
    let hls = null;
    const shut = () => {
      if (hls) hls.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
      layer.remove();
      document.documentElement.classList.remove('is-playing');
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') shut();
    };
    document.addEventListener('keydown', onKey);
    close.addEventListener('click', shut);
    const showFail = () => {
      fail.hidden = false;
      fail.replaceChildren(node('p', null, 'This stream can’t be played here.'));
      const copy = node('button', 'stream-player-copy', 'Copy link');
      copy.type = 'button';
      copy.addEventListener('click', () => copyLink(stream));
      fail.append(copy);
    };
    video.addEventListener('error', showFail);
    const nativeHls = video.canPlayType('application/vnd.apple.mpegurl');
    if (stream.format === 'hls' && !nativeHls) {
      loadHls().then((Hls) => {
        if (!Hls || !Hls.isSupported()) return showFail();
        hls = new Hls();
        hls.on(Hls.Events.ERROR, (event, data) => {
          if (data && data.fatal) showFail();
        });
        hls.loadSource(stream.url);
        hls.attachMedia(video);
      }).catch(showFail);
    } else {
      video.src = stream.url;
    }
  }

  // ---------- 2. UI: Stream-Liste ----------

  const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  const OUT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5.5h9.5V15M18.5 5.5L6 18" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const LINK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

  function streamItem(stream) {
    const button = node('button', 'stream-item');
    button.type = 'button';
    const text = node('span', 'stream-text');
    text.append(node('span', 'stream-label', null));
    text.firstChild.textContent = stream.label;
    stream.details.slice(0, 3).forEach((line) => {
      const detail = node('span', 'stream-detail');
      detail.textContent = line;
      text.append(detail);
    });
    const icon = node('span', 'stream-icon');
    icon.innerHTML = stream.kind === 'direct' ? (playsInBrowser(stream) ? PLAY_ICON : LINK_ICON) : OUT_ICON;
    button.append(text, icon);
    button.addEventListener('click', () => onStreamSelect(stream));
    return button;
  }

  function paintResults(container, results) {
    if (!results.length) {
      container.replaceChildren(node('p', 'stream-note', 'None of your addons provides streams for this.'));
      return;
    }
    const blocks = results.map((result) => {
      const block = node('div', 'stream-addon');
      const head = node('div', 'stream-addon-head');
      if (result.addon.logo) {
        const logo = document.createElement('img');
        logo.className = 'stream-addon-logo';
        logo.alt = '';
        logo.src = result.addon.logo;
        logo.onerror = () => logo.remove();
        head.append(logo);
      }
      const name = node('span', 'stream-addon-name');
      name.textContent = result.addon.name;
      head.append(name);
      if (result.status === 'loading') head.append(node('span', 'stream-addon-state is-loading', 'Searching…'));
      else if (result.status === 'error') head.append(node('span', 'stream-addon-state', result.error === 'timeout' ? 'No answer' : 'Not reachable'));
      else if (result.status === 'empty') head.append(node('span', 'stream-addon-state', 'Nothing found'));
      else head.append(node('span', 'stream-addon-state', String(result.streams.length)));
      block.append(head);
      result.streams.forEach((stream) => block.append(streamItem(stream)));
      return block;
    });
    container.replaceChildren(...blocks);
  }

  // Öffnet den Tab: fragt alle Addons und zeichnet laufend die Liste. Gibt cancel() zurück.
  function renderStreamTab(container, target) {
    container.classList.add('stream-tab');
    const query = fetchAllStreams(target.type, target.id, (results) => {
      if (!container.isConnected) {
        query.cancel();
        return;
      }
      paintResults(container, results);
    });
    return query;
  }

  globalThis.MovieStreams = {
    readAddons,
    addAddon,
    removeAddon,
    activeAddons,
    hasAddons,
    fetchAllStreams,
    renderStreamTab,
    onStreamSelect,
    openPlayer,
  };
})();
