importScripts('similarity.config.js', 'similarity.js', 'layout.js');

let active = 0;
let vocabPromise = null;

function ensureVocab() {
  if (self.VOCABULARY) return Promise.resolve();
  if (!vocabPromise) {
    vocabPromise = fetch('data/vocabulary.json')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (data) self.VOCABULARY = data;
      })
      .catch(() => null);
  }
  return vocabPromise;
}

self.onmessage = async (event) => {
  const data = event.data || {};
  const id = data.id;
  active = id;
  try {
    await ensureVocab();
    const stop = { shouldStop() { return active !== id; } };
    const result = data.mode === 'full'
      ? await self.Layout.layoutAll(data.films || [], stop)
      : await self.Layout.relayout(data.films || [], data.positions || {}, stop);
    if (active !== id) return;
    if (!result) {
      self.postMessage({ id, cancelled: true });
      return;
    }
    self.postMessage({ id, full: data.mode === 'full', nodes: result.nodes });
  } catch (error) {
    if (active !== id) return;
    self.postMessage({ id, error: error && error.message ? error.message : 'Layout fehlgeschlagen' });
  }
};
