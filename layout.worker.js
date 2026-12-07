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
    const result = await self.Layout.relayout(data.films || [], data.positions || {}, {
      shouldStop() { return active !== id; },
    });
    if (active !== id) return;
    if (!result) {
      self.postMessage({ id, cancelled: true });
      return;
    }
    self.postMessage({ id, nodes: result.nodes });
  } catch (error) {
    if (active !== id) return;
    self.postMessage({ id, error: error && error.message ? error.message : 'Layout fehlgeschlagen' });
  }
};
