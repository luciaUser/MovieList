(function attachTasteTags(root) {
  const MOODS = {
    tension: { h: 200, spread: 46, s: 58 },
    mind: { h: 250, spread: 40, s: 50 },
    dark: { h: 355, spread: 34, s: 60 },
    romance: { h: 330, spread: 38, s: 52 },
    energy: { h: 22, spread: 30, s: 72 },
    calm: { h: 40, spread: 30, s: 45 },
    wonder: { h: 150, spread: 36, s: 50 },
    humor: { h: 52, spread: 28, s: 62 },
  };

  const TAGS = [
    { id: 'twist-hungry', en: 'Twist-hungry', de: 'Twist-hungrig', mood: 'tension' },
    { id: 'plot-detective', en: 'Plot detective', de: 'Plot-Detektiv', mood: 'tension' },
    { id: 'edge-of-seat', en: 'Edge-of-seat', de: 'Sitzkanten-Typ', mood: 'tension' },
    { id: 'puzzle-solver', en: 'Puzzle-solver', de: 'Rätsellöser', mood: 'tension' },
    { id: 'cerebral', en: 'Cerebral', de: 'Kopfkino-Typ', mood: 'mind' },
    { id: 'detail-obsessed', en: 'Detail-obsessed', de: 'Detailverliebt', mood: 'mind' },
    { id: 'mind-bender', en: 'Mind-bender fan', de: 'Mindbender-Fan', mood: 'mind' },
    { id: 'rewatcher', en: 'Rewatcher', de: 'Mehrfachseher', mood: 'mind' },
    { id: 'dark-hearted', en: 'Dark-hearted', de: 'Schwarzes Herz', mood: 'dark' },
    { id: 'noir-soul', en: 'Noir soul', de: 'Noir-Seele', mood: 'dark' },
    { id: 'unflinching', en: 'Unflinching', de: 'Unerschrocken', mood: 'dark' },
    { id: 'moral-grey', en: 'Moral grey', de: 'Grauzonen-Fan', mood: 'dark' },
    { id: 'hopeless-romantic', en: 'Hopeless romantic', de: 'Hoffnungslos romantisch', mood: 'romance' },
    { id: 'heart-on-sleeve', en: 'Heart-on-sleeve', de: 'Herz auf der Zunge', mood: 'romance' },
    { id: 'tearjerker-proof', en: 'Tearjerker-proof', de: 'Tränenfest', mood: 'romance' },
    { id: 'swoon-seeker', en: 'Swoon-seeker', de: 'Schwärmer', mood: 'romance' },
    { id: 'adrenaline-chaser', en: 'Adrenaline-chaser', de: 'Adrenalin-Jäger', mood: 'energy' },
    { id: 'popcorn-warrior', en: 'Popcorn warrior', de: 'Popcorn-Krieger', mood: 'energy' },
    { id: 'big-screen-soul', en: 'Big-screen soul', de: 'Leinwand-Seele', mood: 'energy' },
    { id: 'blockbuster-heart', en: 'Blockbuster heart', de: 'Blockbuster-Herz', mood: 'energy' },
    { id: 'slow-burner', en: 'Slow-burner', de: 'Slow-Burn-Fan', mood: 'calm' },
    { id: 'old-school', en: 'Old-school', de: 'Alte Schule', mood: 'calm' },
    { id: 'nostalgic', en: 'Nostalgic', de: 'Nostalgiker', mood: 'calm' },
    { id: 'atmosphere-lover', en: 'Atmosphere lover', de: 'Atmosphären-Fan', mood: 'calm' },
    { id: 'dreamer', en: 'Dreamer', de: 'Träumer', mood: 'wonder' },
    { id: 'world-builder', en: 'World-builder', de: 'Welten-Bauer', mood: 'wonder' },
    { id: 'wonder-seeker', en: 'Wonder-seeker', de: 'Staunender', mood: 'wonder' },
    { id: 'escapist', en: 'Escapist', de: 'Eskapist', mood: 'wonder' },
    { id: 'dry-wit', en: 'Dry wit', de: 'Trockener Humor', mood: 'humor' },
    { id: 'chaos-lover', en: 'Chaos lover', de: 'Chaos-Liebhaber', mood: 'humor' },
    { id: 'feel-good-seeker', en: 'Feel-good seeker', de: 'Feel-Good-Sucher', mood: 'humor' },
  ];

  const byIdMap = {};
  TAGS.forEach((tag) => { byIdMap[tag.id] = tag; });

  const H_OFF = [0, 0.55, -0.35, 0.9, -0.8, 0.25, -0.55, 0.7, -0.15, 0.45, -1];
  const LIGHT = [30, 38, 26, 42, 33, 24, 40, 29, 36, 27, 34];

  function byId(id) {
    return byIdMap[String(id || '').trim()] || null;
  }

  function label(id, lang) {
    const tag = byId(id);
    if (!tag) return '';
    return lang === 'de' ? tag.de : tag.en;
  }

  function nudge(id) {
    let n = 0;
    const text = String(id || '');
    for (let i = 0; i < text.length; i += 1) n += text.charCodeAt(i);
    return n % 29;
  }

  function border(id, seed) {
    const tag = byId(id);
    const mood = tag && MOODS[tag.mood];
    if (!mood) return '';
    const index = Number(seed) || 0;
    const from = index * 53 + nudge(id);
    const stops = H_OFF.map((off, i) => {
      const hue = (mood.h + off * mood.spread / 2 + 360) % 360;
      const shown = Math.round(hue * 10) / 10;
      const start = (i / 11) * 100;
      const end = ((i + 1) / 11) * 100;
      return `hsl(${shown} ${mood.s}% ${LIGHT[i]}%) ${start}% ${end}%`;
    });
    return `conic-gradient(from ${from}deg, ${stops.join(', ')})`;
  }

  root.TasteTags = { MOODS, TAGS, byId, label, border };
})(typeof globalThis !== 'undefined' ? globalThis : this);
