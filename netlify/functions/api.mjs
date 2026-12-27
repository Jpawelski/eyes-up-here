// Eyes Up Here API: parties, photos, live gaze sharing and replay recordings.
// Storage is Netlify Blobs. One function serves every /api/* route.
import { getStore } from "@netlify/blobs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const LIMITS = {
  photos: 30,
  photoBytes: 4_000_000,
  viewers: 20,
  title: 60,
  name: 20,
  caption: 120,
  batch: 500,
  samplesPerViewer: 30_000,
  staleMs: 12_000,
};
const COLORS = 8;
const ALPHABET = "23456789bcdfghjkmnpqrstvwxyz";

const store = () => globalThis.__EUH_TEST_STORE__ ?? getStore({ name: "eyes-up-here", consistency: "strong" });

const makeId = (n) => Array.from(randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join("");
const hash = (v) => createHash("sha256").update(String(v)).digest("hex");
const sameHash = (value, expected) => {
  if (!value || !expected) return false;
  const a = Buffer.from(hash(value)), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const fail = (status, message) => json({ error: message }, status);
const clean = (value, max) =>
  String(value ?? "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, max);
const num = (value, lo, hi, fallback = lo) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
const isPartyId = (v) => /^[2-9a-z]{10}$/.test(v ?? "");
const isSmallId = (v) => /^[2-9a-z]{6,16}$/.test(v ?? "");

const keys = {
  meta: (id) => `party/${id}/meta`,
  live: (id) => `party/${id}/live`,
  photo: (id, pid) => `party/${id}/photo/${pid}`,
  rec: (id, vid) => `party/${id}/rec/${vid}`,
  recPrefix: (id) => `party/${id}/rec/`,
};

const publicMeta = (meta) => ({
  id: meta.id,
  title: meta.title,
  host: meta.host,
  createdAt: meta.createdAt,
  photos: meta.photos,
});

async function readBody(req) {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

async function createParty(req) {
  const body = await readBody(req);
  if (!body) return fail(400, "Send the party title and host name as JSON.");
  const id = makeId(10);
  const hostKey = makeId(24);
  const meta = {
    id,
    title: clean(body.title, LIMITS.title) || "Eyes Up Here",
    host: clean(body.host, LIMITS.name) || "Host",
    hostHash: hash(hostKey),
    createdAt: Date.now(),
    photos: [],
  };
  await store().setJSON(keys.meta(id), meta);
  return json({ ...publicMeta(meta), hostKey }, 201);
}

async function addPhoto(req, meta) {
  if (meta.photos.length >= LIMITS.photos) return fail(400, `A party holds up to ${LIMITS.photos} photos.`);
  const type = (req.headers.get("content-type") || "").split(";")[0].trim();
  if (!["image/jpeg", "image/png", "image/webp"].includes(type)) return fail(415, "Photos must be JPEG, PNG or WebP.");
  const bytes = await req.arrayBuffer();
  if (!bytes.byteLength) return fail(400, "The photo was empty.");
  if (bytes.byteLength > LIMITS.photoBytes) return fail(413, "That photo is too large after resizing.");
  const url = new URL(req.url);
  const photo = {
    id: makeId(8),
    caption: clean(url.searchParams.get("caption"), LIMITS.caption),
    w: Math.round(num(url.searchParams.get("w"), 1, 8000, 1600)),
    h: Math.round(num(url.searchParams.get("h"), 1, 8000, 900)),
  };
  await store().set(keys.photo(meta.id, photo.id), bytes, { metadata: { type } });
  meta.photos.push(photo);
  await store().setJSON(keys.meta(meta.id), meta);
  return json({ photo, photos: meta.photos }, 201);
}

async function servePhoto(id, pid) {
  if (!isPartyId(id) || !isSmallId(pid)) return fail(404, "Photo not found.");
  const entry = await store().getWithMetadata(keys.photo(id, pid), { type: "arrayBuffer" });
  if (entry === null) return fail(404, "Photo not found.");
  return new Response(entry.data, {
    headers: {
      "content-type": entry.metadata?.type || "image/jpeg",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}

/**
 * One heartbeat: the caller says where they are looking and gets back everyone else.
 * The live document is rewritten by every viewer, so each beat carries that viewer's
 * whole state. A lost write is repaired by the next beat a moment later.
 */
async function beat(req, meta) {
  const body = await readBody(req);
  if (!body || !isSmallId(body.v)) return fail(400, "Missing viewer id.");
  const now = Date.now();
  const live = (await store().get(keys.live(meta.id), { type: "json" })) ?? { viewers: {}, idx: 0, rev: 0 };
  for (const [vid, v] of Object.entries(live.viewers)) {
    if (now - v.seen > LIMITS.staleMs) delete live.viewers[vid];
  }
  const isHost = sameHash(body.hostKey, meta.hostHash);
  const prev = live.viewers[body.v];
  if (!prev && Object.keys(live.viewers).length >= LIMITS.viewers) return fail(429, "This party is full.");
  let color = prev?.color;
  if (color === undefined) {
    const used = new Set(Object.values(live.viewers).map((v) => v.color));
    color = [...Array(COLORS).keys()].find((c) => !used.has(c)) ?? Object.keys(live.viewers).length % COLORS;
  }
  live.viewers[body.v] = {
    name: clean(body.name, LIMITS.name) || "Guest",
    color,
    mode: body.mode === "eyes" ? "eyes" : "pointer",
    x: Math.round(num(body.x, 0, 1000, 500)),
    y: Math.round(num(body.y, 0, 1000, 500)),
    on: body.on ? 1 : 0,
    rolls: Math.round(num(body.rolls, 0, 9999, 0)),
    host: isHost ? 1 : 0,
    seen: now,
  };
  if (isHost) {
    live.idx = Math.round(num(body.idx, 0, Math.max(0, meta.photos.length - 1), 0));
    live.rev = meta.photos.length;
    live.hostSeen = now;
  }
  await store().setJSON(keys.live(meta.id), live);
  return json({
    now,
    you: { color, host: isHost },
    idx: live.idx,
    rev: live.rev,
    hostHere: !!live.hostSeen && now - live.hostSeen < LIMITS.staleMs,
    viewers: Object.entries(live.viewers).map(([id, v]) => ({
      id, name: v.name, color: v.color, mode: v.mode, x: v.x, y: v.y, on: v.on, rolls: v.rolls, host: v.host,
    })),
  });
}

/** Appends a batch of one viewer's recorded looks: [ms since party creation, photo index, x, y, flag]. */
async function record(req, meta) {
  const body = await readBody(req);
  if (!body || !isSmallId(body.v) || !Array.isArray(body.samples)) return fail(400, "Missing viewer id or samples.");
  const samples = body.samples
    .slice(0, LIMITS.batch)
    .filter((s) => Array.isArray(s) && s.length >= 4)
    .map((s) => [
      Math.round(num(s[0], 0, 864e5 * 30, 0)),
      Math.round(num(s[1], 0, LIMITS.photos - 1, 0)),
      Math.round(num(s[2], 0, 1000, 500)),
      Math.round(num(s[3], 0, 1000, 500)),
      Math.round(num(s[4], 0, 3, 0)),
    ]);
  const key = keys.rec(meta.id, body.v);
  const rec = (await store().get(key, { type: "json" })) ?? { samples: [] };
  rec.name = clean(body.name, LIMITS.name) || "Guest";
  rec.color = Math.round(num(body.color, 0, COLORS - 1, 0));
  rec.mode = body.mode === "eyes" ? "eyes" : "pointer";
  rec.samples = rec.samples.concat(samples).slice(-LIMITS.samplesPerViewer);
  await store().setJSON(key, rec);
  return json({ saved: samples.length, total: rec.samples.length });
}

async function replay(meta) {
  const { blobs } = await store().list({ prefix: keys.recPrefix(meta.id) });
  const recs = await Promise.all(
    blobs.slice(0, 40).map(async (b) => {
      const rec = await store().get(b.key, { type: "json" });
      return rec && { id: b.key.split("/").pop(), name: rec.name, color: rec.color, mode: rec.mode, samples: rec.samples };
    }),
  );
  return json({ party: publicMeta(meta), viewers: recs.filter((r) => r && r.samples.length) });
}

export default async (req) => {
  try {
    const url = new URL(req.url);
    const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
    const method = req.method;

    if (parts[0] === "party" && parts.length === 1 && method === "POST") return createParty(req);
    if (parts[0] === "photo" && parts.length === 3 && method === "GET") return servePhoto(parts[1], parts[2]);

    if (parts[0] === "party" && isPartyId(parts[1])) {
      const meta = await store().get(keys.meta(parts[1]), { type: "json" });
      if (!meta) return fail(404, "That party link doesn't exist. Ask the host for a fresh one.");
      const action = parts[2];
      const isHost = sameHash(req.headers.get("x-host-key"), meta.hostHash);

      if (!action && method === "GET") return json({ ...publicMeta(meta), isHost });
      if (action === "beat" && method === "POST") return beat(req, meta);
      if (action === "rec" && method === "POST") return record(req, meta);
      if (action === "replay" && method === "GET") return replay(meta);

      if (action === "photo") {
        if (!isHost) return fail(403, "Only the host can change the photos.");
        if (method === "POST" && parts.length === 3) return addPhoto(req, meta);
        const index = meta.photos.findIndex((p) => p.id === parts[3]);
        if (index < 0) return fail(404, "Photo not found.");
        if (method === "DELETE") {
          const [gone] = meta.photos.splice(index, 1);
          await store().setJSON(keys.meta(meta.id), meta);
          await store().delete(keys.photo(meta.id, gone.id));
          return json({ photos: meta.photos });
        }
        if (method === "PATCH") {
          const body = await readBody(req);
          meta.photos[index].caption = clean(body?.caption, LIMITS.caption);
          await store().setJSON(keys.meta(meta.id), meta);
          return json({ photos: meta.photos });
        }
      }
    }
    return fail(404, "Not found.");
  } catch (error) {
    console.error("Eyes Up Here API error:", error);
    return fail(500, "Something went wrong on the server. Try again.");
  }
};

export const config = { path: "/api/*" };
