const BASE = 'https://api.themoviedb.org/3';

function token() {
  return process.env.TMDB_ACCESS_TOKEN || '';
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function get(path) {
  if (!token()) return null;
  const run = () => fetch(`${BASE}${path}`, {
    headers: {
      Authorization: `Bearer ${token()}`,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(8000),
  });
  let response = await run();
  if (response.status === 429) {
    await wait(1200);
    response = await run();
  }
  if (!response.ok) return null;
  return response.json();
}

function yearOf(item) {
  return String(item?.release_date || item?.first_air_date || '').slice(0, 4);
}

function releaseOf(item) {
  const text = String(item?.release_date || item?.first_air_date || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

function shape(item, yearMatch) {
  if (!item) return null;
  return {
    id: item.id,
    mediaType: item.media_type === 'tv' || item.first_air_date ? 'tv' : 'movie',
    title: item.title || item.name || '',
    originalTitle: item.original_title || item.original_name || '',
    year: yearOf(item),
    posterPath: item.poster_path || null,
    yearMatch: Boolean(yearMatch),
    releaseDate: releaseOf(item),
  };
}

function pick(results, year) {
  const yearText = year == null || year === '' ? '' : String(year);
  const yearHit = yearText
    ? results.find((item) => yearOf(item) === yearText && item.poster_path)
    : null;
  const posterHit = results.find((item) => item.poster_path);
  const match = yearHit || posterHit || null;
  return { match, yearMatch: Boolean(yearHit) };
}

function mediaHits(results) {
  return (Array.isArray(results) ? results : []).filter((item) => (
    item && (item.media_type === 'movie' || item.media_type === 'tv') && (item.title || item.name)
  ));
}

export async function search(query, year, options = {}) {
  const text = String(query || '').trim();
  if (!text) return null;
  const data = await get(`/search/multi?query=${encodeURIComponent(text)}&language=de-DE`);
  const results = Array.isArray(data?.results) ? data.results : [];
  if (!results.length) return null;
  if (options.prefer === 'movie' || options.prefer === 'tv') {
    const typed = results.filter((item) => item.media_type === options.prefer);
    const preferred = pick(typed, year);
    if (preferred.match) return shape(preferred.match, preferred.yearMatch);
  }
  const any = pick(results, year);
  return shape(any.match, any.yearMatch);
}

export async function searchHits(query, year, limit = 8) {
  const text = String(query || '').trim();
  if (!text) return [];
  const data = await get(`/search/multi?query=${encodeURIComponent(text)}&language=de-DE`);
  const yearText = year == null || year === '' ? '' : String(year);
  const ranked = mediaHits(data?.results).slice().sort((a, b) => (
    yearText ? Number(yearOf(b) === yearText) - Number(yearOf(a) === yearText) : 0
  ));
  return ranked.slice(0, limit).map((item) => shape(item, Boolean(yearText) && yearOf(item) === yearText));
}

export async function upcomingFeedHits(limit = 60) {
  const today = new Date();
  const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).toISOString().slice(0, 10);
  const until = new Date(today.getFullYear() + 3, today.getMonth(), today.getDate()).toISOString().slice(0, 10);
  // Nur Filme, die noch nirgends erschienen sind (primary_release_date) und einen Kinostart haben (Typ 2/3), nach Beliebtheit.
  const base = `/discover/movie?language=de-DE&include_adult=false&include_video=false&sort_by=popularity.desc&with_release_type=2|3&release_date.gte=${from}&release_date.lte=${until}&primary_release_date.gte=${from}&primary_release_date.lte=${until}`;
  const pages = await Promise.all([1, 2, 3, 4, 5].map((page) => get(`${base}&page=${page}`).catch(() => null)));
  const seen = new Set();
  const items = [];
  pages.forEach((data) => {
    (Array.isArray(data?.results) ? data.results : []).forEach((item) => {
      if (!item || !item.id || seen.has(item.id) || !item.poster_path || !(item.title || item.name)) return;
      seen.add(item.id);
      items.push(item);
    });
  });
  items.sort((a, b) => (Number(b.popularity) || 0) - (Number(a.popularity) || 0));
  return items.slice(0, limit).map((item) => shape({ ...item, media_type: 'movie' }, false));
}

// Ausgeklappte Upcoming-Liste: pro Stufe 2 Seiten datierte Filme (auch ferne Zukunft, jede Startart)
// und 3 Seiten noch ohne Datum (noch keine Stimmen, kein Datum), beides nach Beliebtheit.
export async function upcomingMoreHits(step = 1) {
  const level = Math.max(1, Math.min(160, Math.floor(Number(step) || 1)));
  const today = new Date();
  const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).toISOString().slice(0, 10);
  const common = '/discover/movie?language=de-DE&include_adult=false&include_video=false&sort_by=popularity.desc';
  const dated = `${common}&primary_release_date.gte=${from}`;
  const open = `${common}&vote_count.lte=0`;
  const datedPages = [level * 2 - 1, level * 2];
  const openPages = [level * 3 - 2, level * 3 - 1, level * 3];
  const fetchPage = (base, page) => (page <= 500 ? get(`${base}&page=${page}`).catch(() => null) : Promise.resolve(null));
  const [datedData, openData] = await Promise.all([
    Promise.all(datedPages.map((page) => fetchPage(dated, page))),
    Promise.all(openPages.map((page) => fetchPage(open, page))),
  ]);
  let more = false;
  const seen = new Set();
  const hits = [];
  const take = (data, keep) => {
    if (!data) return;
    const total = Math.min(500, Number(data.total_pages) || 0);
    if (Number(data.page) < total) more = true;
    (Array.isArray(data.results) ? data.results : []).forEach((item) => {
      if (!item || !item.id || seen.has(item.id) || !item.poster_path || !(item.title || item.name)) return;
      if (!keep(item)) return;
      seen.add(item.id);
      hits.push({ item, popularity: Number(item.popularity) || 0 });
    });
  };
  datedData.forEach((data) => take(data, (item) => Boolean(item.release_date)));
  openData.forEach((data) => take(data, (item) => !item.release_date));
  hits.sort((a, b) => b.popularity - a.popularity);
  return {
    hits: hits.map(({ item }) => shape({ ...item, media_type: 'movie' }, false)),
    more,
  };
}

// Hot-Ansicht: Filme/Serien nach Feed (for you, popular, new, upcoming), Streamingdienst und Genre.
const HOT_PROVIDERS = {
  netflix: '8|1796',
  hbo: '1899|384',
  disney: '337',
  apple: '350',
  amazon: '9|119|2100',
};

function isoDay(offset) {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + offset)).toISOString().slice(0, 10);
}

export async function hotPage(options) {
  const opts = options || {};
  const type = opts.type === 'tv' ? 'tv' : 'movie';
  const feed = ['popular', 'new', 'upcoming'].includes(opts.feed) ? opts.feed : 'foryou';
  const page = Math.max(1, Math.min(400, Math.floor(Number(opts.page) || 1)));
  const shift = Math.max(0, Math.min(9, Math.floor(Number(opts.shift) || 0)));
  const genre = /^\d+$/.test(String(opts.genre || '')) ? String(opts.genre) : '';
  const provider = HOT_PROVIDERS[String(opts.provider || '')] || '';
  const region = /^[A-Z]{2}$/.test(String(opts.region || '')) ? String(opts.region) : 'CH';
  const lang = opts.lang === 'de' ? 'de-DE' : 'en-US';
  const seeds = String(opts.seeds || '').split(',').map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0).slice(0, 4);
  const dateKey = type === 'tv' ? 'first_air_date' : 'primary_release_date';
  const today = isoDay(0);
  let base = `/discover/${type}?language=${lang}&include_adult=false&include_video=false`;
  if (provider) base += `&with_watch_providers=${provider}&watch_region=${region}&with_watch_monetization_types=flatrate`;
  const seen = new Set();
  const hits = [];
  const keep = (item) => {
    if (!item || !item.id || seen.has(item.id) || !item.poster_path || !(item.title || item.name) || item.adult) return;
    if (genre && Array.isArray(item.genre_ids) && !item.genre_ids.includes(Number(genre))) return;
    seen.add(item.id);
    hits.push(item);
  };
  const discover = async (query, at) => {
    const data = await grab(`${base}${query}&page=${at}`);
    (Array.isArray(data && data.results) ? data.results : []).forEach(keep);
    return Number(data && data.total_pages) > at && at < 500;
  };
  const withGenre = genre ? `&with_genres=${genre}` : '';
  let more = false;
  if (feed === 'popular') {
    more = await discover(`&sort_by=popularity.desc&vote_count.gte=${type === 'tv' ? 20 : 50}&${dateKey}.lte=${today}${withGenre}`, page);
  } else if (feed === 'new') {
    const from = isoDay(provider ? -180 : -90);
    more = await discover(`&sort_by=popularity.desc&${dateKey}.gte=${from}&${dateKey}.lte=${today}${withGenre}`, page);
  } else if (feed === 'upcoming') {
    more = await discover(`&sort_by=popularity.desc&${dateKey}.gte=${isoDay(1)}${withGenre}`, page);
  } else {
    // For you: Empfehlungen zu gut bewerteten eigenen Titeln, sonst gut bewertete Titel aus den Lieblingsgenres
    const recs = seeds.length
      ? await Promise.all(seeds.map((id) => grab(`/${type}/${id}/recommendations?language=${lang}&page=${page}`)))
      : [];
    const counts = new Map();
    recs.forEach((data) => (Array.isArray(data && data.results) ? data.results : []).forEach((item) => {
      (Array.isArray(item && item.genre_ids) ? item.genre_ids : []).forEach((id) => counts.set(id, (counts.get(id) || 0) + 1));
    }));
    if (!provider) {
      recs.forEach((data) => (Array.isArray(data && data.results) ? data.results : []).forEach((item) => {
        const date = String(item && (item.release_date || item.first_air_date) || '');
        if (date && date > today) return;
        if (Number(item && item.vote_count) < 30) return;
        keep(item);
      }));
      more = recs.some((data) => Number(data && data.total_pages) > page);
    }
    if (hits.length < 12) {
      const liked = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id]) => id).join('|');
      const genres = genre ? `&with_genres=${genre}` : liked ? `&with_genres=${encodeURIComponent(liked)}` : '';
      const votes = provider ? 100 : 500;
      const at = page + shift;
      const further = await discover(`&sort_by=vote_average.desc&vote_count.gte=${votes}&${dateKey}.lte=${today}${genres}`, at);
      more = more || further;
    }
    for (let i = hits.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [hits[i], hits[j]] = [hits[j], hits[i]];
    }
  }
  return {
    hits: hits.map((item) => ({
      ...shape({ ...item, media_type: type }, false),
      vote: Number(item.vote_count) >= 10 && Number(item.vote_average) > 0 ? Number(item.vote_average) : null,
    })),
    more,
  };
}

// Serien: Staffeln (ohne «Specials») und Episoden einer Staffel, für die Episodenwahl im Streams-Tab
export async function tvSeasons(id, language) {
  const numericId = Number(id);
  if (!Number.isFinite(numericId)) return null;
  const locale = language === 'de' ? 'de-DE' : 'en-US';
  const data = await grab(`/tv/${numericId}?language=${locale}`);
  if (!data) return null;
  const seasons = (Array.isArray(data.seasons) ? data.seasons : [])
    .filter((season) => season && Number(season.season_number) > 0 && Number(season.episode_count) > 0)
    .map((season) => ({
      season: Number(season.season_number),
      name: String(season.name || ''),
      episodes: Number(season.episode_count),
      airDate: String(season.air_date || ''),
    }));
  return { seasons };
}

export async function tvSeason(id, season, language) {
  const numericId = Number(id);
  const number = Number(season);
  if (!Number.isFinite(numericId) || !Number.isFinite(number) || number < 0) return null;
  const locale = language === 'de' ? 'de-DE' : 'en-US';
  const data = await grab(`/tv/${numericId}/season/${number}?language=${locale}`);
  if (!data) return null;
  const episodes = (Array.isArray(data.episodes) ? data.episodes : [])
    .filter((episode) => episode && Number.isFinite(Number(episode.episode_number)))
    .map((episode) => ({
      episode: Number(episode.episode_number),
      name: String(episode.name || ''),
      airDate: String(episode.air_date || ''),
    }));
  return { season: number, episodes };
}

export async function directorName(type, id) {
  const kind = type === 'tv' ? 'tv' : 'movie';
  if (!id) return '';
  if (kind === 'tv') {
    const payload = await get(`/tv/${id}?language=de-DE`);
    const created = payload && Array.isArray(payload.created_by) ? payload.created_by[0] : null;
    if (created && created.name) return created.name;
  }
  const credits = await get(`/${kind}/${id}/credits?language=en-US`);
  const crew = credits && Array.isArray(credits.crew) ? credits.crew : [];
  const director = crew.find((person) => person.job === 'Director');
  return director && director.name ? director.name : '';
}

export async function findByImdb(imdbId) {
  const id = String(imdbId || '').trim();
  if (!/^tt\d+$/i.test(id)) return null;
  const data = await get(`/find/${encodeURIComponent(id)}?external_source=imdb_id`);
  const movie = data?.movie_results?.[0];
  const tv = data?.tv_results?.[0];
  const hit = movie || tv;
  if (!hit) return null;
  return shape({ ...hit, media_type: movie ? 'movie' : 'tv' }, false);
}

const GENRE_EN = {
  28: 'Action',
  12: 'Adventure',
  16: 'Animation',
  35: 'Comedy',
  80: 'Crime',
  99: 'Documentary',
  18: 'Drama',
  10751: 'Family',
  14: 'Fantasy',
  36: 'History',
  27: 'Horror',
  10402: 'Music',
  9648: 'Mystery',
  10749: 'Romance',
  878: 'Science Fiction',
  10770: 'TV Movie',
  53: 'Thriller',
  10752: 'War',
  37: 'Western',
  10759: 'Action & Adventure',
  10762: 'Kids',
  10763: 'News',
  10764: 'Reality',
  10765: 'Sci-Fi & Fantasy',
  10766: 'Soap',
  10767: 'Talk',
  10768: 'War & Politics',
};

const GENRE_DE = {
  28: 'Action',
  12: 'Abenteuer',
  16: 'Animation',
  35: 'Komödie',
  80: 'Krimi',
  99: 'Dokumentation',
  18: 'Drama',
  10751: 'Familie',
  14: 'Fantasy',
  36: 'Historie',
  27: 'Horror',
  10402: 'Musik',
  9648: 'Mystery',
  10749: 'Romantik',
  878: 'Science-Fiction',
  10770: 'TV-Film',
  53: 'Thriller',
  10752: 'Krieg',
  37: 'Western',
  10759: 'Action & Adventure',
  10762: 'Kids',
  10763: 'News',
  10764: 'Reality',
  10765: 'Sci-Fi & Fantasy',
  10766: 'Soap',
  10767: 'Talk',
  10768: 'War & Politics',
};

function genreNames(item, language) {
  const named = Array.isArray(item && item.genres)
    ? item.genres.map((genre) => (genre && genre.name) || '').filter(Boolean)
    : [];
  if (named.length) return named.slice(0, 3);
  const table = language === 'de' ? GENRE_DE : GENRE_EN;
  const ids = Array.isArray(item && item.genre_ids) ? item.genre_ids : [];
  return ids.map((id) => table[id]).filter(Boolean).slice(0, 3);
}

function goodMovie(item, type) {
  if (!item || !item.id) return null;
  const kind = type === 'tv' ? 'tv' : 'movie';
  if (item.media_type && item.media_type !== kind) return null;
  const vote = Number(item.vote_average);
  const votes = Number(item.vote_count);
  if (!Number.isFinite(vote) || !Number.isFinite(votes) || vote < 7 || votes < 300) return null;
  const title = kind === 'tv' ? (item.name || item.title || '') : (item.title || item.name || '');
  if (!title) return null;
  const date = String(kind === 'tv' ? (item.first_air_date || item.release_date || '') : (item.release_date || '')).slice(0, 10);
  const original = kind === 'tv' ? (item.original_name || item.original_title || '') : (item.original_title || item.original_name || '');
  return {
    tmdbId: item.id,
    type: kind,
    title,
    original: original && original !== title ? original : '',
    year: date.slice(0, 4),
    poster: item.poster_path ? `https://image.tmdb.org/t/p/w342${item.poster_path}` : '',
    vote: Math.round(vote * 10) / 10,
    votes,
    overview: String(item.overview || '').trim(),
    genres: genreNames(item, 'en'),
  };
}

function resultList(data) {
  return Array.isArray(data && data.results) ? data.results : [];
}

function pageContinues(data, page) {
  return Number(data && data.total_pages) > page;
}

async function grab(path) {
  try {
    return await get(path);
  } catch {
    return null;
  }
}

export async function recommendBundle(kind, id, page) {
  const type = kind === 'tv' ? 'tv' : 'movie';
  const pageNum = Math.min(20, Math.max(1, Number.parseInt(page, 10) || 1));
  const numericId = Number(id);
  if (!Number.isFinite(numericId)) {
    return { page: pageNum, more: false, director: '', films: [] };
  }
  const [credits, recs, sims] = await Promise.all([
    grab(`/${type}/${numericId}/credits?language=en-US`),
    grab(`/${type}/${numericId}/recommendations?language=en-US&page=${pageNum}`),
    grab(`/${type}/${numericId}/similar?language=en-US&page=${pageNum}`),
  ]);
  const crew = credits && Array.isArray(credits.crew) ? credits.crew : [];
  const director = crew.find((person) => person && person.job === 'Director' && person.id) || null;
  const cast = (credits && Array.isArray(credits.cast) ? credits.cast : [])
    .filter((person) => person && person.id && person.name)
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
    .slice(0, 5);
  const discoverPath = type === 'tv' ? '/discover/tv' : '/discover/movie';
  const jobs = [];
  if (director) {
    jobs.push(grab(`${discoverPath}?with_crew=${director.id}&page=${pageNum}&vote_count.gte=300&vote_average.gte=7&sort_by=vote_average.desc&include_adult=false&language=en-US`).then((data) => ({
      kind: 'director',
      data,
    })));
  }
  cast.forEach((person) => {
    jobs.push(grab(`${discoverPath}?with_cast=${person.id}&page=${pageNum}&vote_count.gte=300&vote_average.gte=7&sort_by=vote_average.desc&include_adult=false&language=en-US`).then((data) => ({
      kind: 'cast',
      name: person.name,
      data,
    })));
  });
  const discovered = await Promise.all(jobs);
  const map = new Map();
  const add = (item, source, extra) => {
    const row = goodMovie(item, type);
    if (!row || row.tmdbId === numericId) return;
    let current = map.get(row.tmdbId);
    if (!current) {
      current = {
        ...row,
        sources: [],
        cast: [],
        sameDirector: false,
      };
      map.set(row.tmdbId, current);
    }
    if (!current.sources.includes(source)) current.sources.push(source);
    if (extra && extra.sameDirector) current.sameDirector = true;
    if (extra && extra.castName && !current.cast.includes(extra.castName)) current.cast.push(extra.castName);
    if (row.overview && !current.overview) current.overview = row.overview;
    if (row.genres && row.genres.length && (!current.genres || !current.genres.length)) current.genres = row.genres;
  };
  resultList(recs).forEach((item) => add(item, 'recommendations'));
  resultList(sims).forEach((item) => add(item, 'similar'));
  discovered.forEach((entry) => {
    resultList(entry && entry.data).forEach((item) => {
      if (entry.kind === 'director') add(item, 'director', { sameDirector: true });
      else add(item, 'cast', { castName: entry.name });
    });
  });
  return {
    page: pageNum,
    more: pageContinues(recs, pageNum) || pageContinues(sims, pageNum),
    director: director && director.name ? director.name : '',
    films: [...map.values()],
  };
}

export async function filmCard(type, id, language) {
  const kind = type === 'tv' ? 'tv' : 'movie';
  const numericId = Number(id);
  if (!Number.isFinite(numericId)) return null;
  const locale = language === 'de' ? 'de-DE' : 'en-US';
  let payload = await grab(`/${kind}/${numericId}?language=${locale}&append_to_response=credits`);
  if (!payload && locale !== 'en-US') {
    payload = await grab(`/${kind}/${numericId}?language=en-US&append_to_response=credits`);
  }
  if (!payload) return null;
  const credits = payload.credits || {};
  const crew = Array.isArray(credits.crew) ? credits.crew : [];
  const director = crew.find((person) => person && person.job === 'Director' && person.name);
  const cast = (Array.isArray(credits.cast) ? credits.cast : [])
    .filter((person) => person && person.name)
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
    .slice(0, 8)
    .map((person) => person.name);
  let overview = String(payload.overview || '').trim();
  let genres = genreNames(payload, language === 'de' ? 'de' : 'en');
  if (locale !== 'en-US' && (!overview || !genres.length)) {
    const english = await grab(`/${kind}/${numericId}?language=en-US`);
    if (!overview) overview = String(english && english.overview || '').trim();
    if (!genres.length) genres = genreNames(english, 'en');
  }
  return {
    director: director && director.name ? director.name : '',
    cast,
    overview,
    genres,
  };
}

// Trailer auf YouTube: zuerst in der App-Sprache, sonst Englisch, sonst irgendeine Sprache.
export async function filmTrailer(type, id, language) {
  const kind = type === 'tv' ? 'tv' : 'movie';
  const numericId = Number(id);
  if (!Number.isFinite(numericId)) return null;
  const pick = (data) => {
    const list = (Array.isArray(data && data.results) ? data.results : [])
      .filter((video) => video && video.site === 'YouTube' && video.key && (video.type === 'Trailer' || video.type === 'Teaser'));
    if (!list.length) return null;
    const rank = (video) => (video.type === 'Trailer' ? 0 : 2) + (video.official ? 0 : 1);
    list.sort((a, b) => rank(a) - rank(b) || String(b.published_at || '').localeCompare(String(a.published_at || '')));
    return { key: list[0].key, name: String(list[0].name || '') };
  };
  const locales = language === 'de' ? ['de-DE', 'en-US'] : ['en-US'];
  for (const locale of locales) {
    const found = pick(await grab(`/${kind}/${numericId}/videos?language=${locale}`));
    if (found) return found;
  }
  return pick(await grab(`/${kind}/${numericId}/videos`));
}

export async function details(type, id) {
  const kind = type === 'tv' ? 'tv' : 'movie';
  const append = kind === 'tv'
    ? 'keywords,credits,content_ratings,external_ids'
    : 'keywords,credits,release_dates,external_ids';
  const payload = await get(`/${kind}/${id}?language=en-US&append_to_response=${append}`);
  if (!payload) return null;
  if (!String(payload.overview || '').trim()) {
    const german = await get(`/${kind}/${id}?language=de-DE`);
    const text = german && String(german.overview || '').trim();
    if (text) payload.overview = text;
  }
  return payload;
}
