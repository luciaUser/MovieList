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

  // ---------- Addons: pro Konto in Supabase (Tabelle user_addons), im Speicher zwischengespeichert ----------
  // Ohne Konto/Verbindung: Fallback auf localStorage (alter Schlüssel, wird beim Laden ins Konto übernommen).

  let cache = [];
  let loaded = false;

  function cloud() {
    const api = globalThis.Cloud;
    return api && api.listAddons ? api : null;
  }

  function readLegacy() {
    try {
      const list = JSON.parse(localStorage.getItem(ADDON_KEY) || '[]');
      return Array.isArray(list) ? list.filter((item) => item && item.base) : [];
    } catch {
      return [];
    }
  }

  function writeLegacy(list) {
    try {
      if (list && list.length) localStorage.setItem(ADDON_KEY, JSON.stringify(list));
      else localStorage.removeItem(ADDON_KEY);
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

  // nur die Felder, die die App braucht (hält die Zeile in der Datenbank klein)
  function slimManifest(manifest) {
    const pick = ['id', 'version', 'name', 'description', 'logo', 'types', 'resources', 'idPrefixes', 'behaviorHints'];
    const out = {};
    pick.forEach((key) => {
      if (manifest && manifest[key] != null) out[key] = manifest[key];
    });
    return out;
  }

  function fromRow(row) {
    const manifest = row.manifest || {};
    return {
      base: row.url,
      id: manifest.id || row.url,
      name: manifest.name || row.url,
      description: manifest.description || '',
      logo: manifest.logo || '',
      manifest,
      enabled: row.enabled !== false,
      position: Number(row.position) || 0,
    };
  }

  function readAddons() {
    const list = loaded ? cache : readLegacy();
    return list.slice().sort((a, b) => (a.position || 0) - (b.position || 0));
  }

  // Beim Anmelden aufrufen: holt die Addons des Kontos; alte lokale Addons werden einmal übernommen
  async function load() {
    const api = cloud();
    if (!api) {
      cache = readLegacy();
      loaded = true;
      return readAddons();
    }
    try {
      let rows = await api.listAddons();
      const legacy = readLegacy();
      if (!rows.length && legacy.length) {
        for (const [index, item] of legacy.entries()) {
          await api.saveAddon({ url: item.base, manifest: slimManifest(item.manifest || {}), enabled: item.enabled !== false, position: index });
        }
        writeLegacy([]);
        rows = await api.listAddons();
      }
      cache = rows.map(fromRow);
      loaded = true;
    } catch {
      cache = readLegacy();
      loaded = true;
    }
    return readAddons();
  }

  function clear() {
    cache = [];
    loaded = false;
  }

  async function persist(item) {
    const api = cloud();
    if (api) await api.saveAddon({ url: item.base, manifest: item.manifest, enabled: item.enabled, position: item.position });
    else writeLegacy(cache);
  }

  async function addAddon(url) {
    const base = baseOf(url);
    if (!/^https?:\/\/[^/\s]+/i.test(base)) throw new Error('Invalid addon address');
    let manifest = null;
    try {
      const response = await fetch(`${base}/manifest.json`);
      if (!response.ok) throw new Error('unreachable');
      manifest = await response.json();
    } catch {
      throw new Error('Addon not reachable');
    }
    if (!manifest || !manifest.id || !manifest.name) throw new Error('Not a valid addon');
    if (!loaded) await load();
    const position = cache.reduce((max, item) => Math.max(max, item.position || 0), -1) + 1;
    const existing = cache.find((item) => item.base === base);
    const item = fromRow({ url: base, manifest: slimManifest(manifest), enabled: true, position: existing ? existing.position : position });
    await persist(item);
    cache = cache.filter((entry) => entry.base !== base).concat(item);
    return item;
  }

  async function removeAddon(url) {
    const base = baseOf(url);
    const api = cloud();
    if (api) await api.deleteAddon(base);
    cache = cache.filter((item) => item.base !== base);
    if (!api) writeLegacy(cache);
  }

  async function setEnabled(url, on) {
    const item = cache.find((entry) => entry.base === baseOf(url));
    if (!item) return;
    item.enabled = Boolean(on);
    await persist(item);
  }

  // Reihenfolge ändern: step -1 = nach oben, +1 = nach unten
  async function moveAddon(url, step) {
    const list = readAddons();
    const index = list.findIndex((item) => item.base === baseOf(url));
    const other = list[index + step];
    if (index < 0 || !other) return;
    const item = list[index];
    list[index] = other;
    list[index + step] = item;
    list.forEach((entry, position) => {
      entry.position = position;
    });
    await Promise.all(list.map((entry) => persist(entry)));
  }

  function activeAddons() {
    return readAddons().filter((item) => item.enabled !== false);
  }

  function hasAddons() {
    return activeAddons().length > 0;
  }

  // Liefert dieses Addon die Ressource (stream, subtitles …) für diesen Typ und diese ID?
  function servesResource(addon, name, type, id) {
    const manifest = addon.manifest || {};
    const resources = Array.isArray(manifest.resources) ? manifest.resources : [];
    const prefixOk = (prefixes) => !Array.isArray(prefixes) || !prefixes.length || prefixes.some((prefix) => String(id).startsWith(prefix));
    return resources.some((resource) => {
      if (resource === name) {
        const types = Array.isArray(manifest.types) ? manifest.types : [];
        return (!types.length || types.includes(type)) && prefixOk(manifest.idPrefixes);
      }
      if (resource && resource.name === name) {
        const types = Array.isArray(resource.types) ? resource.types : manifest.types || [];
        return (!types.length || types.includes(type)) && prefixOk(resource.idPrefixes || manifest.idPrefixes);
      }
      return false;
    });
  }

  function servesStreams(addon, type, id) {
    return servesResource(addon, 'stream', type, id);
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
     // NEU: Ressourcen-Hashes (wie Stremio infoHash) nicht mehr verwerfen
     if (raw.infoHash) {
      const hash = String(raw.infoHash).trim();
      const trackers = Array.isArray(raw.sources)
        ? raw.sources
            .filter((s) => typeof s === 'string' && s.startsWith('tracker:'))
            .map((s) => `&tr=${encodeURIComponent(s.slice(8))}`)
            .join('')
        : '';
      return {
        ...base,
        kind: 'hash',
        infoHash: hash,
        fileIdx: raw.fileIdx ?? null,
        url: `magnet:?xt=urn:btih:${encodeURIComponent(hash)}${trackers}`,
        format: 'other',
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
        .filter(Boolean)
        .map((stream) => ({ ...stream, target: { type, id } }))
        // Direkte Links zuerst: sie laufen ohne Zusatz-App, Hash-Streams brauchen einen Server oder eine Torrent-App
        .map((stream, index) => ({ stream, index }))
        .sort((a, b) => (a.stream.kind === 'hash') - (b.stream.kind === 'hash') || a.index - b.index)
        .map((entry) => entry.stream);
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

  const SERVER_KEY = 'movieplot-stream-server'; // Optional vom Nutzer gesetzte Server-Basis-URL

  function customRoute(stream) {
    if (stream.kind !== 'hash') return false;

    let serverBase = '';
    try {
      serverBase = String(localStorage.getItem(SERVER_KEY) || '').trim().replace(/\/+$/, '');
    } catch {
      serverBase = '';
    }

    // 1. Wenn der Nutzer einen eigenen Streaming-Server (z. B. Stremio Service) hinterlegt hat:
    if (serverBase) {
      const idx = stream.fileIdx != null ? stream.fileIdx : 0;
      // Dateiname aus dem Addon (falls vorhanden) verrät das Format: MKV & Co. gleich an IINA/VLC übergeben
      const hints = (stream.raw && stream.raw.behaviorHints) || {};
      const known = Boolean(hints.filename);
      const directStream = {
        ...stream,
        kind: 'direct',
        url: `${serverBase}/${encodeURIComponent(stream.infoHash)}/${encodeURIComponent(idx)}`,
        format: known ? formatOf('', hints) : 'mp4',
      };
      if (known && directStream.format === 'other') openHandoff(directStream);
      else openPlayer(directStream);
      return true;
    }

    // 2. Fallback: Übergabe an externe App (VLC, Infuse, System-Handler)
    openHandoff(stream);
    return true;
  }


  function onStreamSelect(stream) {
    if (!stream) return;
    if (customRoute(stream)) return;
    if (stream.kind === 'youtube' || stream.kind === 'external') {
      window.open(stream.url, '_blank', 'noopener');
      return;
    }
    if (playsInBrowser(stream)) {
      openPlayer(stream);
      return;
    }
    openHandoff(stream);
  }

  // ---------- Übergabe an Player-Apps (MKV, http, Streams mit eigenen Headern …) ----------

  function platform() {
    const ua = navigator.userAgent || '';
    const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
    if (/iPhone|iPad|iPod/.test(ua) || touchMac) return 'ios';
    if (/Macintosh/.test(ua)) return 'mac';
    if (/Android/.test(ua)) return 'android';
    return 'other';
  }

  function handoffTargets(stream) {
    if (stream.kind === 'hash') {
      return [
        { label: 'Open in external app', href: stream.url, blank: false },
      ];
    }
    const enc = encodeURIComponent(stream.url);
    const kind = platform();
    const list = [];
    if (kind === 'ios') {
      list.push({ label: 'Infuse', href: `infuse://x-callback-url/play?url=${enc}` });
      list.push({ label: 'VLC', href: `vlc-x-callback://x-callback-url/stream?url=${enc}` });
    } else if (kind === 'mac') {
      list.push({ label: 'IINA', href: `iina://weblink?url=${enc}` });
    } else if (kind === 'android') {
      const plain = stream.url.replace(/^https?:\/\//i, '');
      const scheme = /^https/i.test(stream.url) ? 'https' : 'http';
      list.push({ label: 'VLC', href: `intent://${plain}#Intent;scheme=${scheme};package=org.videolan.vlc;type=video/*;end` });
    }
    list.push({ label: 'Open link', href: stream.url, blank: true });
    return list;
  }

  function openHandoff(stream) {
    const layer = node('div', 'stream-handoff');
    const card = node('div', 'stream-handoff-card');
    const title = node('p', 'stream-handoff-title', 'Open with');
    const what = node('p', 'stream-handoff-what');
    what.textContent = [stream.label, stream.details[0]].filter(Boolean).join(' · ');
    card.append(title, what);
    const shut = () => {
      layer.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') shut();
    };
    handoffTargets(stream).forEach((target) => {
      const button = node('button', 'stream-handoff-option', target.label);
      button.type = 'button';
      button.addEventListener('click', () => {
        shut();
        if (target.blank) window.open(target.href, '_blank', 'noopener');
        else window.location.href = target.href;
      });
      card.append(button);
    });
    const copy = node('button', 'stream-handoff-option', 'Copy link');
    copy.type = 'button';
    copy.addEventListener('click', () => {
      shut();
      copyLink(stream);
    });
    const cancel = node('button', 'stream-handoff-cancel', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', shut);
    card.append(copy, cancel);
    layer.append(card);
    layer.addEventListener('click', (event) => {
      if (event.target === layer) shut();
    });
    document.addEventListener('keydown', onKey);
    document.body.append(layer);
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

  // ---------- Untertitel: vom Stream mitgeliefert oder von Addons mit «subtitles» ----------

  const SUB_KEY = 'movieplot-sub-lang';
  const LANG_3 = {
    eng: 'en', ger: 'de', deu: 'de', fre: 'fr', fra: 'fr', spa: 'es', ita: 'it', por: 'pt', pob: 'pt-BR',
    dut: 'nl', nld: 'nl', rus: 'ru', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', ara: 'ar', tur: 'tr',
    pol: 'pl', swe: 'sv', nor: 'no', dan: 'da', fin: 'fi', gre: 'el', ell: 'el', heb: 'he', hun: 'hu',
    cze: 'cs', ces: 'cs', rum: 'ro', ron: 'ro', hin: 'hi', ukr: 'uk', hrv: 'hr', srp: 'sr', slv: 'sl',
    bul: 'bg', tha: 'th', vie: 'vi', ind: 'id', may: 'ms', msa: 'ms', per: 'fa', fas: 'fa',
  };

  function langCode(value) {
    const raw = String(value || '').trim().toLowerCase();
    return LANG_3[raw] || raw;
  }

  function langName(code) {
    try {
      const lang = globalThis.I18n && globalThis.I18n.lang ? globalThis.I18n.lang() : 'en';
      const names = new Intl.DisplayNames([lang === 'de' ? 'de' : 'en'], { type: 'language' });
      return names.of(code) || code;
    } catch {
      return code || '?';
    }
  }

  async function collectSubtitles(stream) {
    const list = (stream.subtitles || []).map((item) => ({ url: item.url, lang: langCode(item.lang), source: stream.addonName }));
    const target = stream.target;
    if (target) {
      const addons = activeAddons().filter((addon) => servesResource(addon, 'subtitles', target.type, target.id));
      const answers = await Promise.all(addons.map(async (addon) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        try {
          const response = await fetch(`${addon.base}/subtitles/${encodeURIComponent(target.type)}/${encodeURIComponent(target.id)}.json`, { signal: controller.signal });
          if (!response.ok) return [];
          const data = await response.json();
          return (Array.isArray(data && data.subtitles) ? data.subtitles : [])
            .filter((item) => item && item.url)
            .map((item) => ({ url: item.url, lang: langCode(item.lang), source: addon.name }));
        } catch {
          return [];
        } finally {
          clearTimeout(timer);
        }
      }));
      answers.forEach((items) => list.push(...items));
    }
    const seen = new Set();
    return list.filter((item) => {
      if (!item.url || seen.has(item.url)) return false;
      seen.add(item.url);
      return true;
    });
  }

  // SRT → WebVTT (Browser zeigen nur WebVTT an)
  function toVtt(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r/g, '');
    if (/^\s*WEBVTT/.test(clean)) return clean;
    return `WEBVTT\n\n${clean.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}`;
  }

  async function subtitleTrack(item) {
    const response = await fetch(item.url);
    if (!response.ok) throw new Error('subtitle');
    const text = await response.text();
    return URL.createObjectURL(new Blob([toVtt(text)], { type: 'text/vtt' }));
  }

  function openPlayer(stream) {
    const layer = node('div', 'stream-player');
    const bar = node('div', 'stream-player-bar');
    const title = node('div', 'stream-player-title');
    title.textContent = stream.label || stream.addonName || '';
    const cc = node('button', 'stream-player-cc', 'CC');
    cc.type = 'button';
    cc.hidden = true;
    cc.setAttribute('aria-label', tr('Subtitles'));
    cc.setAttribute('aria-expanded', 'false');
    const ccMenu = node('div', 'stream-player-subs');
    ccMenu.hidden = true;
    const close = node('button', 'stream-player-close');
    close.type = 'button';
    close.setAttribute('aria-label', tr('Close'));
    close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    bar.append(title, cc, close, ccMenu);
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
    const blobs = [];
    const shut = () => {
      if (hls) hls.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
      blobs.forEach((url) => URL.revokeObjectURL(url));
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
      const other = node('button', 'stream-player-copy', 'Open with …');
      other.type = 'button';
      other.addEventListener('click', () => {
        shut();
        openHandoff(stream);
      });
      fail.append(other);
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

    // Untertitel: Liste holen, CC-Knopf zeigen, zuletzt gewählte Sprache automatisch
    const choose = async (item) => {
      [...video.querySelectorAll('track')].forEach((track) => track.remove());
      [...video.textTracks].forEach((track) => {
        track.mode = 'disabled';
      });
      ccMenu.querySelectorAll('button').forEach((button) => button.setAttribute('aria-pressed', button.dataset.url === (item ? item.url : '') ? 'true' : 'false'));
      cc.classList.toggle('is-on', Boolean(item));
      try {
        localStorage.setItem(SUB_KEY, item ? item.lang : '');
      } catch {
        /* optional */
      }
      if (!item) return;
      try {
        const url = await subtitleTrack(item);
        blobs.push(url);
        const track = document.createElement('track');
        track.kind = 'subtitles';
        track.srclang = item.lang;
        track.label = langName(item.lang);
        track.src = url;
        track.default = true;
        video.append(track);
        track.addEventListener('load', () => {
          track.track.mode = 'showing';
        });
        if (track.track) track.track.mode = 'showing';
      } catch {
        cc.classList.remove('is-on');
        toast('Subtitle could not be loaded');
      }
    };
    collectSubtitles(stream).then((subs) => {
      if (!layer.isConnected || !subs.length) return;
      cc.hidden = false;
      const counts = {};
      const off = node('button', 'stream-player-sub', 'Off');
      off.type = 'button';
      off.dataset.url = '';
      off.setAttribute('aria-pressed', 'true');
      off.addEventListener('click', () => {
        ccMenu.hidden = true;
        choose(null);
      });
      const items = subs.slice().sort((a, b) => langName(a.lang).localeCompare(langName(b.lang)));
      ccMenu.replaceChildren(off, ...items.map((item) => {
        counts[item.lang] = (counts[item.lang] || 0) + 1;
        const button = node('button', 'stream-player-sub');
        button.type = 'button';
        button.dataset.url = item.url;
        button.textContent = `${langName(item.lang)}${counts[item.lang] > 1 ? ` ${counts[item.lang]}` : ''}`;
        button.addEventListener('click', () => {
          ccMenu.hidden = true;
          cc.setAttribute('aria-expanded', 'false');
          choose(item);
        });
        return button;
      }));
      let saved = '';
      try {
        saved = localStorage.getItem(SUB_KEY) || '';
      } catch {
        saved = '';
      }
      const preferred = saved && items.find((item) => item.lang === saved);
      if (preferred) choose(preferred);
    });
    cc.addEventListener('click', () => {
      ccMenu.hidden = !ccMenu.hidden;
      cc.setAttribute('aria-expanded', ccMenu.hidden ? 'false' : 'true');
    });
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
    load,
    clear,
    readAddons,
    addAddon,
    removeAddon,
    setEnabled,
    moveAddon,
    activeAddons,
    hasAddons,
    fetchAllStreams,
    renderStreamTab,
    onStreamSelect,
    openPlayer,
    openHandoff,
  };
})();
