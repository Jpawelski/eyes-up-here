// Turns recorded looks into awards, highlights and heatmap data.
// A sample is [ms since party creation, photo index, x 0..1000, y 0..1000, flag].
// flag 1 = eye roll at that moment, flag 2 = looking off the photo.

const CELL_NAMES = [
  "top left", "top middle", "top right",
  "middle left", "dead center", "middle right",
  "bottom left", "bottom middle", "bottom right",
];

const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
const pct = (v) => `${Math.round(v * 100)}%`;

export function viewerStats(viewer) {
  const all = viewer.samples;
  const on = all.filter((s) => s[4] !== 2);
  const byPhoto = new Map();
  for (const s of on) {
    if (!byPhoto.has(s[1])) byPhoto.set(s[1], []);
    byPhoto.get(s[1]).push(s);
  }
  let spreadSum = 0, travel = 0, travelMs = 0;
  for (const list of byPhoto.values()) {
    const mx = mean(list.map((s) => s[2])), my = mean(list.map((s) => s[3]));
    spreadSum += list.reduce((a, s) => a + Math.hypot(s[2] - mx, s[3] - my), 0);
    for (let i = 1; i < list.length; i++) {
      const dt = list[i][0] - list[i - 1][0];
      if (dt > 0 && dt < 1000) {
        travel += Math.hypot(list[i][2] - list[i - 1][2], list[i][3] - list[i - 1][3]);
        travelMs += dt;
      }
    }
  }
  const share = (test) => (on.length ? on.filter(test).length / on.length : 0);
  return {
    looks: on.length,
    rolls: all.filter((s) => s[4] === 1).length,
    off: all.length ? all.filter((s) => s[4] === 2).length / all.length : 0,
    spread: on.length ? spreadSum / on.length / 1000 : 0,
    speed: travelMs ? travel / 1000 / (travelMs / 1000) : 0,
    edges: share((s) => s[2] < 130 || s[2] > 870 || s[3] < 130 || s[3] > 870),
    top: share((s) => s[3] < 333),
    bottom: share((s) => s[3] > 667),
  };
}

/** How far each viewer's eyes were from where the rest of the party was looking, 0..1. */
export function distanceFromGroup(viewers) {
  const bins = new Map();
  viewers.forEach((viewer, vi) => {
    for (const s of viewer.samples) {
      if (s[4] === 2) continue;
      const key = `${s[1]}:${Math.floor(s[0] / 500)}`;
      if (!bins.has(key)) bins.set(key, new Map());
      const bin = bins.get(key);
      if (!bin.has(vi)) bin.set(vi, { x: 0, y: 0, n: 0 });
      const cell = bin.get(vi);
      cell.x += s[2]; cell.y += s[3]; cell.n++;
    }
  });
  const total = viewers.map(() => ({ d: 0, n: 0 }));
  for (const bin of bins.values()) {
    if (bin.size < 2) continue;
    const points = [...bin].map(([vi, c]) => [vi, c.x / c.n, c.y / c.n]);
    for (const [vi, x, y] of points) {
      const others = points.filter((p) => p[0] !== vi);
      const ox = mean(others.map((p) => p[1])), oy = mean(others.map((p) => p[2]));
      total[vi].d += Math.hypot(x - ox, y - oy) / 1000;
      total[vi].n++;
    }
  }
  return total.map((t) => (t.n >= 4 ? t.d / t.n : null));
}

// typical/range turn a raw number into a rough "how unusual is this" score.
const AWARDS = [
  { key: "rolls", title: "CEO of Eye Rolls", icon: "🙄", value: (s) => s.rolls, typical: 0.5, range: 2,
    ok: (s) => s.rolls >= 1, why: (s) => `${s.rolls} eye roll${s.rolls === 1 ? "" : "s"} on the record` },
  { key: "focus", title: "Laser Focus", icon: "🎯", value: (s) => -s.spread, typical: -0.2, range: 0.08,
    why: (s) => `Eyes stayed within a ${pct(Math.max(0.03, Math.min(1, s.spread * 2)))}-wide patch of each photo` },
  { key: "wander", title: "Wandering Eye", icon: "🌀", value: (s) => s.speed, typical: 0.35, range: 0.25,
    why: (s) => `Covered ${s.speed.toFixed(1)} photo-widths every second` },
  { key: "edges", title: "Corner Lurker", icon: "🕵️", value: (s) => s.edges, typical: 0.25, range: 0.15,
    why: (s) => `${pct(s.edges)} of the time on the edges of the photo` },
  { key: "off", title: "Checked Their Phone", icon: "📱", value: (s) => s.off, typical: 0.1, range: 0.12,
    ok: (s) => s.off > 0.08, why: (s) => `Looked away from the photo ${pct(s.off)} of the time` },
  { key: "top", title: "Head in the Clouds", icon: "☁️", value: (s) => s.top, typical: 0.33, range: 0.15,
    why: (s) => `${pct(s.top)} of looks went to the top third` },
  { key: "bottom", title: "Floor Inspector", icon: "👟", value: (s) => s.bottom, typical: 0.33, range: 0.15,
    why: (s) => `${pct(s.bottom)} of looks went to the bottom third` },
  { key: "lone", title: "Lone Wolf", icon: "🐺", value: (s) => s.apart, typical: 0.25, range: 0.1,
    ok: (s) => s.apart !== null, why: (s) => `Usually ${pct(s.apart)} of the photo away from everyone else` },
  { key: "hive", title: "Hive Mind", icon: "🐝", value: (s) => -s.apart, typical: -0.25, range: 0.1,
    ok: (s) => s.apart !== null, why: (s) => `Looked where the group looked, within ${pct(s.apart)} of the photo` },
];

/** One award per viewer, each matched to what stood out most in how they looked. */
export function computeAwards(viewers) {
  const apart = distanceFromGroup(viewers);
  const stats = viewers.map((v, i) => ({ ...viewerStats(v), apart: apart[i] }));
  const pairs = [];
  for (const award of AWARDS) {
    const eligible = stats.map((s) => s.looks >= 10 && (award.ok ? award.ok(s) : true));
    const values = stats.map((s) => award.value(s));
    const pool = values.filter((_, i) => eligible[i]);
    const avg = mean(pool);
    const sd = Math.sqrt(mean(pool.map((v) => (v - avg) ** 2))) || 0;
    stats.forEach((s, i) => {
      if (!eligible[i]) return;
      const unusual = Math.max(-3, Math.min(3, (values[i] - award.typical) / award.range));
      const versusParty = pool.length >= 2 && sd > 0 ? Math.max(-2, Math.min(2, (values[i] - avg) / sd)) : 0;
      pairs.push({ i, award, score: unusual + versusParty });
    });
  }
  pairs.sort((a, b) => b.score - a.score);
  const result = new Array(viewers.length).fill(null);
  const taken = new Set();
  for (const { i, award } of pairs) {
    if (result[i] || taken.has(award.key)) continue;
    taken.add(award.key);
    result[i] = { title: award.title, icon: award.icon, why: award.why(stats[i]) };
  }
  return viewers.map((v, i) => ({
    id: v.id, name: v.name, color: v.color, rolls: stats[i].rolls, looks: stats[i].looks,
    award: result[i] ?? { title: "Mystery Guest", icon: "👻", why: "Barely looked long enough to judge" },
  }));
}

/** For each photo: where the party stared most, and how much of the looking went there. */
export function computeHighlights(viewers, photoCount) {
  const out = [];
  for (let p = 0; p < photoCount; p++) {
    const cells = new Array(9).fill(0);
    let total = 0, rolls = 0;
    for (const v of viewers) {
      for (const s of v.samples) {
        if (s[1] !== p) continue;
        if (s[4] === 1) rolls++;
        if (s[4] === 2) continue;
        cells[Math.min(2, Math.floor(s[3] / 334)) * 3 + Math.min(2, Math.floor(s[2] / 334))]++;
        total++;
      }
    }
    if (!total) { out.push(null); continue; }
    const best = cells.indexOf(Math.max(...cells));
    out.push({ photo: p, spot: CELL_NAMES[best], share: cells[best] / total, looks: total, rolls });
  }
  return out;
}

/**
 * Squeezes the quiet gaps out of one photo's samples so a replay has no dead air.
 * Returns { duration, tracks: [{ viewer index, points: [[replay ms, x, y, flag]] }] }.
 */
export function buildTimeline(viewers, photo) {
  const times = [];
  for (const v of viewers) for (const s of v.samples) if (s[1] === photo) times.push(s[0]);
  times.sort((a, b) => a - b);
  if (!times.length) return { duration: 0, tracks: [] };
  const breaks = [];
  let squeezed = 0;
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap > 2000) { squeezed += gap - 600; breaks.push([times[i], squeezed]); }
  }
  const toReplay = (t) => {
    let cut = 0;
    for (const [at, total] of breaks) { if (t >= at) cut = total; else break; }
    return t - times[0] - cut;
  };
  const tracks = viewers.map((v, index) => ({
    index,
    points: v.samples.filter((s) => s[1] === photo).map((s) => [toReplay(s[0]), s[2], s[3], s[4]]),
  })).filter((t) => t.points.length);
  return { duration: toReplay(times[times.length - 1]), tracks };
}
