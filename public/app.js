import { createTracker } from "./tracker.js";
import { computeAwards, computeHighlights, computePhotoAwards, buildTimeline } from "./awards.js";

const COLORS = ["#22d3ee", "#f472b6", "#a78bfa", "#facc15", "#34d399", "#fb923c", "#60a5fa", "#e879f9"];
const CAL_POINTS = [
  [0.08, 0.12], [0.5, 0.12], [0.92, 0.12],
  [0.08, 0.5], [0.5, 0.5], [0.92, 0.5],
  [0.08, 0.88], [0.5, 0.88], [0.92, 0.88],
];
const VIEWS = ["viewStatus", "viewSetup", "viewWelcome", "viewCalibration", "viewGallery", "viewReplay"];
const MAX_PHOTOS = 30;
const REACTIONS = ["😂", "🔥", "😱", "❤️", "🤨", "💀"];
const FLAG_MARKS = { 1: "🙄", 3: "🎯" };

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const saved = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } },
};
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => "23456789bcdfghjkmnpqrstvwxyz"[b % 28]).join("");

const state = {
  party: null, isHost: false, hostKey: null,
  viewerId: saved.get("euh.viewer") || randomId(),
  name: saved.get("euh.name") || "",
  color: 0,
  localPhotos: [],
  view: "viewStatus",
  entered: false,
  mode: "pointer",
  idx: 0,
  hostHere: false,
  me: { x: 500, y: 500, on: 0, active: false },
  pointer: null,
  rolls: 0,
  finds: 0,
  fx: null,
  fxCount: Math.floor(Math.random() * 1e6),
  knownFx: new Map(),
  spot: null,        // host only: the spot being hidden right now
  arming: false,     // host only: waiting for a tap on the photo
  liveSpot: null,    // what the server says about the current round
  found: 0,
  spotDwell: 0,
  announcedSpot: 0,
  ringUntil: 0,
  locked: new Map(),
  viewers: [],
  knownRolls: new Map(),
  badges: new Map(),
  clockOffset: 0,
  pending: [],
  flushing: false,
  beating: false,
  lastPartyRefresh: 0,
  cal: { index: 0, busy: false },
  replay: { viewers: [], awards: [], photoAwards: [], highlights: [], photo: 0, filter: "all", timeline: null, t: 0, playing: false, last: 0, badges: new Map() },
};
saved.set("euh.viewer", state.viewerId);

// ---------- small helpers ----------

function toast(message, ms = 2800) {
  const el = $("toast");
  el.textContent = message;
  el.classList.remove("opacity-0");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add("opacity-0"), ms);
}

async function api(path, { method = "GET", body, raw, type, host, keepalive } = {}) {
  const headers = {};
  if (host && state.hostKey) headers["x-host-key"] = state.hostKey;
  if (raw) headers["content-type"] = type;
  else if (body) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, keepalive, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  } catch {
    throw new Error("Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "The server had a problem. Try again in a moment.");
  return data;
}

const photos = () => (state.party ? state.party.photos : state.localPhotos);
const photoUrl = (p) => p.url || `/api/photo/${state.party.id}/${p.id}`;
const inviteUrl = () => `${location.origin}${location.pathname}?p=${state.party.id}`;
const partyTime = () => Math.max(0, Math.round(Date.now() + state.clockOffset - state.party.createdAt));

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    const input = $("inviteUrlInput");
    const old = input.value;
    input.value = text;
    input.select();
    const ok = document.execCommand?.("copy");
    input.value = old;
    toast(ok ? done : "Couldn't copy. Select the link and copy it by hand.");
  }
}

function showView(id) {
  state.view = id;
  for (const v of VIEWS) $(v).classList.toggle("hidden", v !== id);
  const inGallery = id === "viewGallery";
  $("topBar").classList.toggle("hidden", id === "viewCalibration");
  $("peopleCount").classList.toggle("hidden", !inGallery);
  $("btnRecenter").classList.toggle("hidden", !(inGallery && state.mode === "eyes"));
  $("btnToggleCam").classList.toggle("hidden", !(inGallery && tracker.running));
  $("liveGazeDot").classList.toggle("hidden", !(inGallery && state.mode === "eyes"));
  $("btnHideSpot").classList.toggle("hidden", !state.isHost);
  if (!inGallery && id !== "viewCalibration") $("webcamBox").classList.add("hidden");
  state.beating = inGallery;
  if (id !== "viewReplay") state.replay.playing = false;
}

/** Sizes a photo frame to the photo's own shape, as large as the screen allows. */
function sizeBox(box, photo) {
  const w = photo?.w || 16, h = photo?.h || 9;
  const available = box.parentElement.clientWidth || 320;
  const maxHeight = Math.max(220, window.innerHeight - 240);
  const width = Math.min(available, (maxHeight * w) / h);
  box.style.width = `${Math.round(width)}px`;
  box.style.height = `${Math.round((width * h) / w)}px`;
}

// ---------- photos: preparing, queue, uploads ----------

async function prepareImage(file) {
  let source, w, h;
  try {
    source = await createImageBitmap(file, { imageOrientation: "from-image" });
    w = source.width; h = source.height;
  } catch {
    source = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("unreadable"));
      img.src = URL.createObjectURL(file);
    });
    w = source.naturalWidth; h = source.naturalHeight;
  }
  const scale = Math.min(1, 1600 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("unreadable");
  return { blob, w: canvas.width, h: canvas.height };
}

function sampleScene(title, bgA, bgB, emoji, subtitle) {
  const c = document.createElement("canvas");
  c.width = 960; c.height = 540;
  const ctx = c.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 960, 540);
  g.addColorStop(0, bgA); g.addColorStop(1, bgB);
  ctx.fillStyle = g; ctx.fillRect(0, 0, 960, 540);
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.beginPath(); ctx.arc(760, 140, 110, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(190, 410, 130, 0, Math.PI * 2); ctx.fill();
  ctx.font = "110px sans-serif"; ctx.textAlign = "center"; ctx.fillText(emoji, 480, 250);
  ctx.fillStyle = "#fff"; ctx.font = "bold 38px sans-serif"; ctx.fillText(title, 480, 340);
  ctx.fillStyle = "rgba(255,255,255,0.75)"; ctx.font = "20px sans-serif"; ctx.fillText(subtitle, 480, 385);
  ctx.font = "44px sans-serif";
  ctx.fillText("🦆", 120, 110);
  ctx.fillText("🍕", 830, 450);
  return new Promise((resolve) => c.toBlob((blob) => resolve({ blob, w: 960, h: 540 }), "image/jpeg", 0.88));
}

async function addSampleScenes() {
  const scenes = [
    ["The Suspicious Duck", "#1e1b4b", "#312e81", "🕵️", "Spot what's hiding in the corner...", "Sample: look closely at the top left"],
    ["Under-Table Chaos", "#064e3b", "#0f766e", "🫣", "Nobody admits they looked here.", "Sample: be honest, where did your eyes go?"],
    ["Peak Ridiculousness", "#4c0519", "#881337", "🤪", "Eye roll if this photo is unhinged.", "Sample: roll your eyes if it's ridiculous"],
  ];
  for (const [title, a, b, emoji, sub, caption] of scenes) {
    const made = await sampleScene(title, a, b, emoji, sub);
    state.localPhotos.push({ ...made, url: URL.createObjectURL(made.blob), caption });
  }
}

async function uploadPhoto(photo) {
  const query = new URLSearchParams({ caption: photo.caption || "", w: photo.w, h: photo.h });
  const res = await api(`/party/${state.party.id}/photo?${query}`, { method: "POST", raw: photo.blob, type: "image/jpeg", host: true });
  state.party.photos = res.photos;
}

function renderQueue() {
  const list = photos();
  $("photoCount").textContent = list.length;
  const queue = $("photoQueue");
  queue.replaceChildren();
  list.forEach((p, index) => {
    const card = document.createElement("div");
    card.className = "rounded-xl bg-zinc-900 border border-white/10 overflow-hidden flex flex-col";
    const frame = document.createElement("div");
    frame.className = "relative h-28 bg-black";
    const img = document.createElement("img");
    img.src = photoUrl(p);
    img.alt = "";
    img.loading = "lazy";
    img.className = "w-full h-full object-contain";
    const remove = document.createElement("button");
    remove.className = "absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-black/75 hover:bg-red-500 text-white text-sm font-bold";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove photo ${index + 1}`);
    remove.onclick = () => removePhoto(index);
    frame.append(img, remove);
    const caption = document.createElement("input");
    caption.id = `caption-${p.id || index}`;
    caption.value = p.caption || "";
    caption.maxLength = 120;
    caption.placeholder = "Caption…";
    caption.setAttribute("aria-label", `Caption for photo ${index + 1}`);
    caption.className = "px-2.5 py-1.5 bg-zinc-950 text-xs text-zinc-200 border-t border-white/10 focus:outline-none";
    caption.onchange = () => setCaption(index, caption.value);
    card.append(frame, caption);
    queue.append(card);
  });
}

async function removePhoto(index) {
  if (photos().length <= 1) return toast("Keep at least one photo.");
  try {
    if (state.party) {
      const res = await api(`/party/${state.party.id}/photo/${state.party.photos[index].id}`, { method: "DELETE", host: true });
      state.party.photos = res.photos;
      state.idx = clamp(state.idx, 0, res.photos.length - 1);
    } else {
      state.localPhotos.splice(index, 1);
    }
    renderQueue();
  } catch (e) { toast(e.message); }
}

async function setCaption(index, caption) {
  const p = photos()[index];
  p.caption = caption;
  if (!state.party) return;
  try {
    await api(`/party/${state.party.id}/photo/${p.id}`, { method: "PATCH", body: { caption }, host: true });
  } catch (e) { toast(e.message); }
}

$("photoUploadInput").addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  let added = 0, failed = 0;
  for (const file of files) {
    if (photos().length >= MAX_PHOTOS) { toast(`A party holds up to ${MAX_PHOTOS} photos.`); break; }
    try {
      const made = await prepareImage(file);
      const photo = { ...made, caption: file.name.replace(/\.[^.]+$/, "").slice(0, 120) };
      if (state.party) await uploadPhoto(photo);
      else state.localPhotos.push({ ...photo, url: URL.createObjectURL(made.blob) });
      added++;
      renderQueue();
    } catch { failed++; }
  }
  if (failed) toast(`${failed} photo${failed === 1 ? "" : "s"} couldn't be added. Try JPEG or PNG files.`);
  else if (added) toast(`Added ${added} photo${added === 1 ? "" : "s"}.`);
  $("photoQueue").scrollTop = $("photoQueue").scrollHeight;
});

// ---------- host setup ----------

function renderSetup() {
  const exists = !!state.party;
  $("createInviteBtn").classList.toggle("hidden", exists);
  $("inviteLinkCard").classList.toggle("hidden", !exists);
  $("hostReplayBtn").classList.toggle("hidden", !exists);
  $("partyTitleInput").readOnly = exists;
  if (exists) {
    $("partyTitleInput").value = state.party.title;
    $("inviteUrlInput").value = inviteUrl();
    $("headerSubtitle").textContent = `Hosting: ${state.party.title}`;
  }
  $("hostNameInput").value = state.name || (exists ? state.party.host : "");
  $("nativeShareBtn").classList.toggle("hidden", !navigator.share);
  renderQueue();
}

let creating = null;
function ensureParty() {
  if (state.party) return Promise.resolve(true);
  creating ??= createParty().finally(() => { creating = null; });
  return creating;
}

async function createParty() {
  if (!state.localPhotos.length) { toast("Add at least one photo first."); return false; }
  const progress = $("createProgress");
  const buttons = [$("createInviteBtn"), $("startHostBtn"), $("startHostNoCamBtn")];
  buttons.forEach((b) => (b.disabled = true));
  progress.classList.remove("hidden");
  progress.textContent = "Creating your party…";
  try {
    state.name = $("hostNameInput").value.trim() || "Host";
    saved.set("euh.name", state.name);
    const made = await api("/party", { method: "POST", body: { title: $("partyTitleInput").value, host: state.name } });
    state.hostKey = made.hostKey;
    state.isHost = true;
    saved.set(`euh.host.${made.id}`, made.hostKey);
    saved.set("euh.lastParty", made.id);
    const queue = state.localPhotos;
    state.party = { id: made.id, title: made.title, host: made.host, createdAt: made.createdAt, photos: [] };
    history.replaceState(null, "", `?p=${made.id}`);
    let failed = 0;
    for (let i = 0; i < queue.length; i++) {
      progress.textContent = `Uploading photo ${i + 1} of ${queue.length}…`;
      try { await uploadPhoto(queue[i]); } catch { failed++; }
    }
    state.localPhotos = [];
    progress.textContent = failed ? `${failed} photo${failed === 1 ? "" : "s"} didn't upload. Add them again below.` : "";
    progress.classList.toggle("hidden", !failed);
    renderSetup();
    return state.party.photos.length > 0;
  } catch (e) {
    progress.textContent = e.message;
    return false;
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}

$("createInviteBtn").onclick = async () => {
  if (await ensureParty()) {
    $("inviteLinkCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
    toast("Invite link ready. Send it to your friends.");
  }
};
$("copyInviteBtn").onclick = () => copyText(inviteUrl(), "Link copied.");
$("btnInvite").onclick = () => copyText(inviteUrl(), "Invite link copied.");
$("smsShareBtn").onclick = () => {
  const body = `Join my "${state.party.title}" viewing party on Eyes Up Here 👀 ${inviteUrl()}`;
  location.href = `sms:?&body=${encodeURIComponent(body)}`;
};
$("nativeShareBtn").onclick = () => {
  navigator.share({ title: "Eyes Up Here", text: `Join my "${state.party.title}" viewing party 👀`, url: inviteUrl() }).catch(() => {});
};
$("startHostBtn").onclick = async () => { if (await ensureParty()) enter(true); };
$("startHostNoCamBtn").onclick = async () => { if (await ensureParty()) enter(false); };
$("hostReplayBtn").onclick = () => openReplay();

// ---------- joining, camera and calibration ----------

const tracker = createTracker({
  video: $("webcamVideo"),
  onTurn(direction) {
    if (state.view !== "viewGallery") return;
    if (changePhoto(direction === "right" ? 1 : -1, true)) showGesture(direction === "right" ? "Head turn → next" : "← Head turn: previous");
  },
  onRoll() { if (state.view === "viewGallery") triggerRoll(); },
  onFace(landmarks) {
    const badge = $("faceBadge");
    badge.textContent = landmarks ? "FACE OK" : "NO FACE";
    badge.className = `absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold ${landmarks ? "bg-emerald-500/90 text-zinc-950" : "bg-red-500/80 text-white"}`;
    if ($("webcamBox").classList.contains("hidden")) return;
    const video = $("webcamVideo"), canvas = $("debugCanvas");
    if (canvas.width !== video.videoWidth) { canvas.width = video.videoWidth || 320; canvas.height = video.videoHeight || 240; }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!landmarks) return;
    ctx.fillStyle = "#22d3ee";
    for (const i of [468, 473]) {
      ctx.beginPath();
      ctx.arc(landmarks[i].x * canvas.width, landmarks[i].y * canvas.height, 6, 0, Math.PI * 2);
      ctx.fill();
    }
  },
});

async function enter(withCamera) {
  if (!state.isHost) {
    state.name = $("guestNameInput").value.trim() || "Guest";
    saved.set("euh.name", state.name);
  }
  state.entered = true;
  if (!withCamera) { state.mode = "pointer"; return openGallery(); }
  toast("Starting your camera…", 8000);
  try {
    await tracker.start();
  } catch {
    state.mode = "pointer";
    toast("No camera here, so your mouse or finger moves your marker instead.", 4500);
    return openGallery();
  }
  $("webcamBox").classList.remove("hidden");
  startCalibration();
}

function startCalibration() {
  tracker.resetCalibration();
  state.cal = { index: 0, busy: false };
  showView("viewCalibration");
  $("webcamBox").classList.remove("hidden");
  placeCalDot();
}

function placeCalDot() {
  const [x, y] = CAL_POINTS[state.cal.index];
  const dot = $("calDot");
  dot.classList.remove("capturing", "hidden");
  dot.style.left = `${x * 100}%`;
  dot.style.top = `${y * 100}%`;
  $("calProgress").textContent = `Dot ${state.cal.index + 1} of ${CAL_POINTS.length}`;
}

async function captureCalPoint() {
  if (state.view !== "viewCalibration" || state.cal.busy) return;
  if (!tracker.hasFace) return toast("Can't see your face. Sit so it fills the small camera view.");
  state.cal.busy = true;
  const dot = $("calDot");
  dot.classList.add("capturing");
  const [x, y] = CAL_POINTS[state.cal.index];
  const ok = await tracker.capture(x, y);
  dot.classList.remove("capturing");
  state.cal.busy = false;
  if (state.view !== "viewCalibration") return;
  if (!ok) return toast("Lost your eyes for a moment. Keep them open and tap the dot again.");
  state.cal.index++;
  if (state.cal.index < CAL_POINTS.length) return placeCalDot();
  const error = tracker.finishCalibration();
  if (error === null) { state.mode = "pointer"; toast("Calibration didn't take. Using your pointer instead."); return openGallery(); }
  state.mode = "eyes";
  toast(error > 0.12 ? "Calibrated, but it was shaky. Tap Re-center if your marker drifts." : "Calibrated. Tap Re-center if your marker drifts.", 4000);
  openGallery();
}

$("calDot").onclick = captureCalPoint;
$("calCancelBtn").onclick = () => {
  state.mode = "pointer";
  toast("Skipped. Your mouse or finger moves your marker; head turns and eye rolls still work.", 4500);
  openGallery();
};
$("welcomeStartBtn").onclick = () => enter(true);
$("welcomeNoCamBtn").onclick = () => enter(false);
$("welcomeReplayBtn").onclick = () => openReplay();

function recenter() {
  if (state.mode !== "eyes") return;
  toast(tracker.recenter() ? "Re-centered. Look at the middle of the screen when you tap this." : "Can't see your face right now.");
}
$("btnRecenter").onclick = recenter;
$("btnToggleCam").onclick = () => $("webcamBox").classList.toggle("hidden");

window.addEventListener("keydown", (e) => {
  if (e.target.matches?.("input, textarea, select")) return;
  if (state.view === "viewCalibration" && (e.code === "Space" || e.code === "Enter")) { e.preventDefault(); captureCalPoint(); }
  else if (state.view === "viewGallery") {
    if (e.key === "r" || e.key === "R") recenter();
    else if (e.key === "ArrowRight") changePhoto(1);
    else if (e.key === "ArrowLeft") changePhoto(-1);
  }
});

// ---------- gallery and live shared gaze ----------

function openGallery() {
  showView("viewGallery");
  renderGallery();
  beatLoop();
  requestAnimationFrame(gazeLoop);
}

function renderGallery() {
  const list = photos();
  state.idx = clamp(state.idx, 0, Math.max(0, list.length - 1));
  const p = list[state.idx];
  const img = $("galleryImage");
  if (p) {
    if (img.dataset.photo !== p.id) { img.src = photoUrl(p); img.dataset.photo = p.id; }
    img.alt = p.caption || `Photo ${state.idx + 1}`;
  }
  $("galleryCaption").textContent = p ? p.caption || "" : "The host hasn't added photos yet.";
  $("photoCounter").textContent = `${list.length ? state.idx + 1 : 0} / ${list.length}`;
  sizeBox($("galleryBox"), p);
}

/** Returns true when the photo actually changed. */
function changePhoto(delta, quiet = false) {
  const count = photos().length;
  if (count < 2) return false;
  if (!state.isHost && state.hostHere) {
    if (!quiet) toast("The host picks the photos in this party.");
    return false;
  }
  state.idx = (state.idx + delta + count) % count;
  setSpot(null);
  renderGallery();
  return true;
}

function showGesture(text, ms = 1200) {
  const banner = $("gestureBanner");
  banner.textContent = text;
  banner.style.opacity = "1";
  clearTimeout(banner._t);
  banner._t = setTimeout(() => (banner.style.opacity = "0"), ms);
}

/** An emoji that floats up from a spot on the photo. */
function popOnPhoto(text, x, y) {
  const el = document.createElement("div");
  el.className = "photo-pop";
  el.textContent = text;
  el.style.left = `${clamp(x, 40, 960) / 10}%`;
  el.style.top = `${clamp(y, 120, 960) / 10}%`;
  $("liveOverlay").append(el);
  setTimeout(() => el.remove(), 1500);
}

function react(index) {
  state.fx = [index, ++state.fxCount];
  popOnPhoto(REACTIONS[index], state.me.x, state.me.y);
  if (state.party) state.pending.push([partyTime(), state.idx, state.me.x, state.me.y, 10 + index]);
}

REACTIONS.forEach((emoji, index) => {
  const b = document.createElement("button");
  b.className = "react-btn";
  b.textContent = emoji;
  b.setAttribute("aria-label", `React with ${emoji}`);
  b.onclick = () => react(index);
  $("reactionBar").append(b);
});

// ---------- the hidden-spot game ----------

function setSpot(spot) {
  state.spot = spot;
  state.arming = false;
  $("galleryBox").classList.remove("arming");
  $("btnHideSpot").textContent = spot ? "Cancel the spot" : "🎯 Hide a spot";
  drawSpotRing();
}

$("btnHideSpot").onclick = () => {
  if (state.spot || state.arming) { setSpot(null); return toast("Spot cancelled."); }
  state.arming = true;
  $("galleryBox").classList.add("arming");
  $("btnHideSpot").textContent = "Cancel";
  toast("Tap the photo where the secret spot should be.", 4000);
};

$("galleryBox").addEventListener("click", (e) => {
  if (!state.arming) return;
  const rect = $("galleryBox").getBoundingClientRect();
  setSpot({
    x: Math.round(clamp((e.clientX - rect.left) / rect.width, 0, 1) * 1000),
    y: Math.round(clamp((e.clientY - rect.top) / rect.height, 0, 1) * 1000),
    n: Date.now(),
  });
  toast("Hidden. The first friend to look at it wins.", 3500);
});

function drawSpotRing() {
  const ring = $("spotRing");
  const live = state.liveSpot;
  const won = live?.by && Date.now() < state.ringUntil && live.idx === state.idx;
  const at = won ? live : state.isHost ? state.spot : null;
  ring.classList.toggle("hidden", !at);
  ring.classList.toggle("found", !!won);
  if (at) { ring.style.left = `${at.x / 10}%`; ring.style.top = `${at.y / 10}%`; }
}

function applySpot(spot) {
  state.liveSpot = spot;
  if (!spot || spot.n !== state.found) state.found = 0;
  if (spot?.by && state.announcedSpot !== spot.n) {
    state.announcedSpot = spot.n;
    state.ringUntil = Date.now() + 5000;
    const mine = spot.by.id === state.viewerId;
    pop(`🎯 ${mine ? "You" : spot.by.name} found it in ${(spot.by.ms / 1000).toFixed(1)}s!`, "#fde047");
    if (mine) {
      state.finds++;
      state.pending.push([partyTime(), state.idx, spot.x, spot.y, 3]);
    }
    if (state.isHost) setTimeout(() => { if (state.spot?.n === spot.n) setSpot(null); }, 5500);
    setTimeout(drawSpotRing, 5100);
  }
  drawSpotRing();
}

/** Calls it out when two people stare at the same spot for a moment. */
function checkLockedEyes(viewers) {
  const now = Date.now();
  const live = new Set();
  for (let a = 0; a < viewers.length; a++) {
    for (let b = a + 1; b < viewers.length; b++) {
      const A = viewers[a], B = viewers[b];
      if (!A.on || !B.on || Math.hypot(A.x - B.x, A.y - B.y) > 60) continue;
      const key = [A.id, B.id].sort().join(":");
      live.add(key);
      const entry = state.locked.get(key) ?? { since: now, told: 0 };
      state.locked.set(key, entry);
      if (now - entry.since > 1400 && now - entry.told > 12000) {
        entry.told = now;
        const name = (v) => (v.id === state.viewerId ? "you" : v.name);
        showGesture(`👀 ${name(A)} and ${name(B)} are staring at the same spot`, 2600);
        popOnPhoto("✨", (A.x + B.x) / 2, (A.y + B.y) / 2);
      }
    }
  }
  for (const [key, entry] of state.locked) if (!live.has(key)) entry.since = now;
}

function pop(text, color = "#f9a8d4") {
  const el = document.createElement("div");
  el.className = "reaction-pop text-2xl sm:text-3xl";
  el.style.color = color;
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 1300);
}

function triggerRoll() {
  state.rolls++;
  state.pending.push([partyTime(), state.idx, state.me.x, state.me.y, 1]);
  pop("🙄 RIDICULOUS!");
}

$("btnPrevPhoto").onclick = () => changePhoto(-1);
$("btnNextPhoto").onclick = () => changePhoto(1);
$("btnEyeRoll").onclick = triggerRoll;

window.addEventListener("pointermove", (e) => { state.pointer = { x: e.clientX, y: e.clientY, at: Date.now() }; });
window.addEventListener("pointerdown", (e) => { state.pointer = { x: e.clientX, y: e.clientY, at: Date.now() }; });
window.addEventListener("resize", () => {
  if (state.view === "viewGallery") renderGallery();
  if (state.view === "viewReplay") selectReplayPhoto(state.replay.photo, true);
});

/** Works out where on the photo this viewer is looking, many times a second. */
function gazeLoop() {
  if (state.view !== "viewGallery") return;
  let screen = null;
  if (state.mode === "eyes") {
    const g = tracker.gaze;
    if (g) {
      screen = { x: g.x * window.innerWidth, y: g.y * window.innerHeight };
      const dot = $("liveGazeDot");
      dot.style.left = `${clamp(screen.x, 0, window.innerWidth)}px`;
      dot.style.top = `${clamp(screen.y, 0, window.innerHeight)}px`;
    }
  } else if (state.pointer && Date.now() - state.pointer.at < 20000) {
    screen = state.pointer;
  }
  if (screen) {
    const rect = $("galleryBox").getBoundingClientRect();
    const nx = (screen.x - rect.left) / rect.width, ny = (screen.y - rect.top) / rect.height;
    state.me = {
      x: Math.round(clamp(nx, 0, 1) * 1000),
      y: Math.round(clamp(ny, 0, 1) * 1000),
      on: nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1 ? 1 : 0,
      active: true,
    };
  } else {
    state.me = { ...state.me, on: 0, active: false };
  }
  const spot = state.liveSpot;
  const onSpot = !state.isHost && spot && !spot.by && spot.idx === state.idx && state.me.on
    && Math.hypot(state.me.x - spot.x, state.me.y - spot.y) < 85;
  if (!onSpot) state.spotDwell = 0;
  else if (!state.spotDwell) state.spotDwell = Date.now();
  else if (Date.now() - state.spotDwell > 450) state.found = spot.n;
  placeBadge(state.viewerId, { name: state.name, color: state.color, x: state.me.x, y: state.me.y, on: state.me.on }, true);
  requestAnimationFrame(gazeLoop);
}

function placeBadge(id, v, isMe) {
  let el = state.badges.get(id);
  if (!el) {
    el = document.createElement("div");
    el.className = `eyeball-badge${isMe ? " is-you" : ""}`;
    const eye = document.createElement("div");
    eye.className = "eyeball";
    const pupil = document.createElement("div");
    pupil.className = "pupil";
    eye.append(pupil);
    el.append(eye, document.createElement("span"));
    $("liveOverlay").append(el);
    state.badges.set(id, el);
  }
  el.style.setProperty("--c", COLORS[v.color % COLORS.length]);
  el.style.left = `${v.x / 10}%`;
  el.style.top = `${v.y / 10}%`;
  el.classList.toggle("away", !v.on);
  const label = isMe ? `${v.name || "You"} (you)` : v.name;
  if (el.lastChild.textContent !== label) el.lastChild.textContent = label;
}

async function beatLoop() {
  if (beatLoop.running) return;
  beatLoop.running = true;
  while (state.beating) {
    try {
      const res = await api(`/party/${state.party.id}/beat`, {
        method: "POST",
        body: {
          v: state.viewerId, name: state.name, mode: state.mode,
          x: state.me.x, y: state.me.y, on: state.me.on,
          idx: state.idx, rolls: state.rolls, finds: state.finds,
          fx: state.fx ?? undefined,
          spot: state.isHost ? state.spot ?? undefined : undefined,
          found: state.found || undefined,
          hostKey: state.isHost ? state.hostKey : undefined,
        },
      });
      applyBeat(res);
      $("galleryNote").classList.add("hidden");
    } catch (e) {
      $("galleryNote").textContent = e.message;
      $("galleryNote").classList.remove("hidden");
      await sleep(1500);
    }
    await sleep(350);
  }
  beatLoop.running = false;
}

function applyBeat(res) {
  state.clockOffset = res.now - Date.now();
  state.color = res.you.color;
  state.hostHere = res.hostHere;
  state.viewers = res.viewers;
  if (!state.isHost && res.hostHere) {
    if (res.rev !== photos().length && Date.now() - state.lastPartyRefresh > 4000) refreshParty();
    if (res.idx !== state.idx && res.idx < photos().length) { state.idx = res.idx; renderGallery(); }
  }
  const here = new Set([state.viewerId]);
  for (const v of res.viewers) {
    if (v.id === state.viewerId) continue;
    here.add(v.id);
    placeBadge(v.id, v, false);
    const before = state.knownRolls.get(v.id);
    if (before !== undefined && v.rolls > before) pop(`🙄 ${v.name}: RIDICULOUS!`, COLORS[v.color % COLORS.length]);
    state.knownRolls.set(v.id, v.rolls);
    const seenFx = state.knownFx.get(v.id);
    if (v.fx && seenFx !== undefined && v.fx[1] !== seenFx) popOnPhoto(REACTIONS[v.fx[0]] ?? "😂", v.x, v.y);
    state.knownFx.set(v.id, v.fx ? v.fx[1] : 0);
  }
  applySpot(res.spot);
  checkLockedEyes(res.viewers.map((v) => (v.id === state.viewerId ? { ...v, ...state.me } : v)));
  for (const [id, el] of state.badges) {
    if (!here.has(id)) { el.remove(); state.badges.delete(id); state.knownRolls.delete(id); state.knownFx.delete(id); }
  }
  const count = res.viewers.length;
  $("peopleCount").textContent = count === 1 ? "Just you so far" : `${count} people here`;
  const note = $("galleryNote");
  if (!state.isHost) {
    const hunting = res.spot && !res.spot.by && res.spot.idx === state.idx;
    note.textContent = hunting
      ? "🎯 The host hid a secret spot in this photo. Find it with your eyes!"
      : res.hostHere ? "The host is flipping the photos. Just look." : "The host isn't here right now, so flip through on your own.";
    note.classList.remove("hidden");
  }
}

async function refreshParty() {
  state.lastPartyRefresh = Date.now();
  try {
    const fresh = await api(`/party/${state.party.id}`);
    state.party.photos = fresh.photos;
    if (state.view === "viewGallery") renderGallery();
  } catch { /* the next beat will try again */ }
}

// ---------- recording looks for the replay ----------

setInterval(() => {
  if (state.view !== "viewGallery" || !state.party || !photos().length || document.hidden) return;
  const looking = state.mode === "eyes" ? tracker.hasFace && state.me.active : state.me.active && Date.now() - state.pointer.at < 6000;
  if (!looking) return;
  // A mouse parked on a button isn't "looking away"; only real eye tracking records that.
  if (!state.me.on && state.mode !== "eyes") return;
  state.pending.push([partyTime(), state.idx, state.me.x, state.me.y, state.me.on ? 0 : 2]);
}, 125);

async function flush(keepalive = false) {
  if (state.flushing || !state.pending.length || !state.party) return;
  state.flushing = true;
  const batch = state.pending.splice(0, 400);
  try {
    await api(`/party/${state.party.id}/rec`, {
      method: "POST", keepalive,
      body: { v: state.viewerId, name: state.name, color: state.color, mode: state.mode, samples: batch },
    });
  } catch {
    state.pending = batch.concat(state.pending).slice(-4000);
  }
  state.flushing = false;
}
setInterval(() => flush(), 4000);
window.addEventListener("pagehide", () => flush(true));
document.addEventListener("visibilitychange", () => { if (document.hidden) flush(true); });

// ---------- replay, heatmap and awards ----------

async function openReplay() {
  showView("viewReplay");
  $("replaySubtitle").textContent = "Collecting everyone's looks…";
  while (state.flushing) await sleep(100);
  await flush();
  await loadReplay();
}

async function loadReplay() {
  const r = state.replay;
  try {
    const data = await api(`/party/${state.party.id}/replay`);
    state.party.photos = data.party.photos;
    r.viewers = data.viewers;
  } catch (e) {
    $("replaySubtitle").textContent = e.message;
    return;
  }
  const empty = !r.viewers.length;
  $("replayEmpty").classList.toggle("hidden", !empty);
  $("replayBody").classList.toggle("hidden", empty);
  $("replaySubtitle").textContent = empty
    ? "No looks recorded yet."
    : `${r.viewers.length} ${r.viewers.length === 1 ? "person" : "people"} recorded. Where everyone stared, and what it says about them.`;
  if (empty) return;
  r.awards = computeAwards(r.viewers);
  r.photoAwards = computePhotoAwards(r.viewers, photos().length);
  r.highlights = computeHighlights(r.viewers, photos().length);
  if (r.filter !== "all" && !r.viewers.some((v) => v.id === r.filter)) r.filter = "all";
  renderAwards();
  renderFilterPills();
  renderThumbs();
  const start = r.highlights[state.idx] ? state.idx : Math.max(0, r.highlights.findIndex(Boolean));
  selectReplayPhoto(start);
}

function renderAwards() {
  const list = $("leaderboardList");
  list.replaceChildren();
  const photoList = $("photoAwardsList");
  photoList.replaceChildren();
  $("photoAwardsCard").classList.toggle("hidden", !state.replay.photoAwards.length);
  state.replay.photoAwards.forEach((a, i) => {
    const card = document.createElement("div");
    card.className = "award-card rounded-xl bg-zinc-900 border border-white/10 p-3";
    card.style.animationDelay = `${(state.replay.awards.length + i) * 0.25}s`;
    const title = document.createElement("div");
    title.className = "text-sm text-zinc-100 font-semibold";
    title.textContent = `${a.icon} ${a.title}`;
    const text = document.createElement("div");
    text.className = "text-[11px] text-zinc-400 mt-0.5";
    text.textContent = a.text;
    card.append(title, text);
    photoList.append(card);
  });
  for (const [i, a] of state.replay.awards.entries()) {
    const card = document.createElement("div");
    card.className = "award-card rounded-xl bg-zinc-900 border border-white/10 p-3 flex items-start justify-between gap-3";
    card.style.animationDelay = `${i * 0.25}s`;
    const text = document.createElement("div");
    text.className = "min-w-0";
    const name = document.createElement("div");
    name.className = "text-sm font-bold truncate";
    name.style.color = COLORS[a.color % COLORS.length];
    name.textContent = a.name;
    const title = document.createElement("div");
    title.className = "text-sm text-zinc-100 font-semibold";
    title.textContent = `${a.award.icon} ${a.award.title}`;
    const why = document.createElement("div");
    why.className = "text-[11px] text-zinc-400 mt-0.5";
    why.textContent = a.award.why;
    text.append(name, title, why);
    const rolls = document.createElement("span");
    rolls.className = "flex-none text-xs font-bold px-2 py-1 rounded-lg bg-zinc-800 tabular-nums";
    rolls.textContent = `🙄 ${a.rolls}`;
    card.append(text, rolls);
    list.append(card);
  }
}

function renderFilterPills() {
  const r = state.replay;
  const pills = $("viewerFilterPills");
  pills.replaceChildren();
  const make = (id, label, color) => {
    const b = document.createElement("button");
    const active = r.filter === id;
    b.className = `px-2.5 py-1 rounded-full text-[11px] font-bold border ${active ? "bg-cyan-400 text-zinc-950 border-cyan-400" : "bg-zinc-800 border-white/10"}`;
    if (!active && color) b.style.color = color;
    b.textContent = label;
    b.setAttribute("aria-pressed", active);
    b.onclick = () => { r.filter = id; renderFilterPills(); selectReplayPhoto(r.photo, true); };
    pills.append(b);
  };
  make("all", "Everyone");
  for (const v of r.viewers) make(v.id, v.name, COLORS[v.color % COLORS.length]);
}

function renderThumbs() {
  const strip = $("replayThumbs");
  strip.replaceChildren();
  photos().forEach((p, i) => {
    const b = document.createElement("button");
    b.className = "thumb";
    b.setAttribute("aria-label", `Photo ${i + 1}`);
    b.setAttribute("aria-pressed", i === state.replay.photo);
    if (!state.replay.highlights[i]) b.style.opacity = "0.4";
    const img = document.createElement("img");
    img.src = photoUrl(p);
    img.alt = "";
    img.loading = "lazy";
    b.append(img);
    b.onclick = () => selectReplayPhoto(i);
    strip.append(b);
  });
}

function selectReplayPhoto(index, keepTime = false) {
  const r = state.replay;
  const list = photos();
  if (!list.length) return;
  r.photo = clamp(index, 0, list.length - 1);
  const p = list[r.photo];
  $("replayImage").src = photoUrl(p);
  $("replayImage").alt = p.caption || `Photo ${r.photo + 1}`;
  sizeBox($("replayBox"), p);
  [...$("replayThumbs").children].forEach((b, i) => b.setAttribute("aria-pressed", i === r.photo));
  const shown = r.filter === "all" ? r.viewers : r.viewers.filter((v) => v.id === r.filter);
  r.shown = shown;
  r.timeline = buildTimeline(shown, r.photo);
  if (!keepTime) { r.t = 0; r.playing = r.timeline.duration > 0; }
  r.t = Math.min(r.t, r.timeline.duration);
  for (const el of r.badges.values()) el.remove();
  r.badges.clear();
  const h = r.highlights[r.photo];
  $("replayHighlight").textContent = h
    ? `Photo ${r.photo + 1}: the party stared most at the ${h.spot} (${Math.round(h.share * 100)}% of all looks)${h.rolls ? `, with ${h.rolls} eye roll${h.rolls === 1 ? "" : "s"}` : ""}.`
    : `Photo ${r.photo + 1}: nobody has looked at this one yet.`;
  drawHeatmap();
  drawReplayFrame();
  syncPlayButton();
  if (r.playing) { r.last = performance.now(); requestAnimationFrame(replayLoop); }
}

function heatPalette() {
  if (heatPalette.data) return heatPalette.data;
  const c = document.createElement("canvas");
  c.width = 256; c.height = 1;
  const ctx = c.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 256, 0);
  g.addColorStop(0, "#1d4ed8"); g.addColorStop(0.35, "#22d3ee"); g.addColorStop(0.6, "#facc15");
  g.addColorStop(0.85, "#f97316"); g.addColorStop(1, "#ef4444");
  ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 1);
  return (heatPalette.data = ctx.getImageData(0, 0, 256, 1).data);
}

function drawHeatmap() {
  const r = state.replay;
  const p = photos()[r.photo];
  const canvas = $("heatmapCanvas");
  const W = 420, H = Math.max(40, Math.round((W * (p?.h || 9)) / (p?.w || 16)));
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, W, H);
  const intensity = Number($("heatmapIntensity").value);
  if (!intensity || !r.shown) return;
  const radius = W * 0.075;
  ctx.globalCompositeOperation = "lighter";
  for (const v of r.shown) {
    for (const s of v.samples) {
      if (s[1] !== r.photo || s[4] === 2) continue;
      const x = (s[2] / 1000) * W, y = (s[3] / 1000) * H;
      const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
      g.addColorStop(0, "rgba(255,255,255,0.045)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
  }
  ctx.globalCompositeOperation = "source-over";
  const image = ctx.getImageData(0, 0, W, H);
  const px = image.data, palette = heatPalette();
  let max = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > max) max = px[i];
  if (!max) return ctx.clearRect(0, 0, W, H);
  for (let i = 0; i < px.length; i += 4) {
    const v = px[i + 3] / max;
    if (v < 0.04) { px[i + 3] = 0; continue; }
    const c = Math.min(255, Math.round(v * 255)) * 4;
    px[i] = palette[c]; px[i + 1] = palette[c + 1]; px[i + 2] = palette[c + 2];
    px[i + 3] = Math.round(Math.pow(v, 0.7) * intensity * 215);
  }
  ctx.putImageData(image, 0, 0);
}

/** The point a viewer was looking at, at a given moment of the replay. */
function pointAt(points, t) {
  let lo = 0, hi = points.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= t) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (at < 0 || t - points[at][0] > 1500) return null;
  const a = points[at], b = points[at + 1];
  let mark = "";
  for (let i = at; i >= 0 && t - points[i][0] < 1200; i--) {
    const flag = points[i][3];
    mark = FLAG_MARKS[flag] ?? (flag >= 10 ? REACTIONS[flag - 10] ?? "" : "");
    if (mark) break;
  }
  if (!b || b[0] - a[0] > 1000) return { x: a[1], y: a[2], off: a[3] === 2, mark };
  const k = (t - a[0]) / (b[0] - a[0] || 1);
  return { x: a[1] + (b[1] - a[1]) * k, y: a[2] + (b[2] - a[2]) * k, off: a[3] === 2, mark };
}

function drawReplayFrame() {
  const r = state.replay;
  if (!r.timeline) return;
  for (const track of r.timeline.tracks) {
    const viewer = r.shown[track.index];
    let el = r.badges.get(viewer.id);
    if (!el) {
      el = document.createElement("div");
      el.className = "eyeball-badge is-you";
      el.style.setProperty("--c", COLORS[viewer.color % COLORS.length]);
      const eye = document.createElement("div");
      eye.className = "eyeball";
      const pupil = document.createElement("div");
      pupil.className = "pupil";
      eye.append(pupil);
      el.append(eye, document.createElement("span"));
      $("replayOverlay").append(el);
      r.badges.set(viewer.id, el);
    }
    const point = pointAt(track.points, r.t);
    el.style.display = point ? "" : "none";
    if (!point) continue;
    el.style.left = `${point.x / 10}%`;
    el.style.top = `${point.y / 10}%`;
    el.classList.toggle("away", point.off);
    const label = point.mark ? `${point.mark} ${viewer.name}` : viewer.name;
    if (el.lastChild.textContent !== label) el.lastChild.textContent = label;
  }
  if (document.activeElement !== $("replayScrubber")) {
    $("replayScrubber").value = r.timeline.duration ? Math.round((r.t / r.timeline.duration) * 1000) : 0;
  }
}

function replayLoop(now) {
  const r = state.replay;
  if (!r.playing || state.view !== "viewReplay") return;
  r.t += (now - r.last) * Number($("replaySpeed").value);
  r.last = now;
  if (r.t >= r.timeline.duration) { r.t = r.timeline.duration; r.playing = false; syncPlayButton(); }
  drawReplayFrame();
  if (r.playing) requestAnimationFrame(replayLoop);
}

function syncPlayButton() {
  const r = state.replay;
  $("btnReplayPlay").textContent = r.playing ? "Pause" : r.timeline && r.t >= r.timeline.duration && r.timeline.duration ? "Again" : "Play";
}

$("btnReplayPlay").onclick = () => {
  const r = state.replay;
  if (!r.timeline?.duration) return;
  if (!r.playing && r.t >= r.timeline.duration) r.t = 0;
  r.playing = !r.playing;
  syncPlayButton();
  if (r.playing) { r.last = performance.now(); requestAnimationFrame(replayLoop); }
};
$("replayScrubber").oninput = (e) => {
  const r = state.replay;
  if (!r.timeline) return;
  r.t = (Number(e.target.value) / 1000) * r.timeline.duration;
  drawReplayFrame();
  syncPlayButton();
};
$("heatmapIntensity").oninput = drawHeatmap;
$("btnRefreshReplay").onclick = loadReplay;
$("btnBackToGallery").onclick = () => {
  if (state.entered) return openGallery();
  if (state.isHost) { showView("viewSetup"); renderSetup(); } else showWelcome();
};
$("btnShareResults").onclick = () => {
  const r = state.replay;
  if (!r.awards.length) return toast("No results to share yet.");
  const lines = r.awards.map((a) => `${a.name}: ${a.award.icon} ${a.award.title}. ${a.award.why}.`)
    .concat(r.photoAwards.map((a) => `${a.icon} ${a.title}: ${a.text}`));
  copyText(`Eyes Up Here results for "${state.party.title}":\n${lines.join("\n")}\n${inviteUrl()}#replay`, "Results copied. Paste them to your friends.");
};
$("btnOpenReplay").onclick = openReplay;

// ---------- start ----------

function showWelcome() {
  $("welcomePartyBadge").textContent = `Invited by ${state.party.host}`;
  $("welcomeTitle").textContent = state.party.title;
  $("guestNameInput").value = state.name;
  $("headerSubtitle").textContent = state.party.title;
  showView("viewWelcome");
}

async function boot() {
  const partyId = new URLSearchParams(location.search).get("p");
  if (!partyId) {
    await addSampleScenes();
    showView("viewSetup");
    renderSetup();
    return;
  }
  state.hostKey = saved.get(`euh.host.${partyId}`);
  try {
    const party = await api(`/party/${encodeURIComponent(partyId)}`, { host: true });
    state.party = { id: party.id, title: party.title, host: party.host, createdAt: party.createdAt, photos: party.photos };
    state.isHost = party.isHost;
  } catch (e) {
    $("statusText").textContent = e.message;
    $("statusHome").classList.remove("hidden");
    return;
  }
  document.title = `${state.party.title} · Eyes Up Here`;
  if (location.hash === "#replay") return openReplay();
  if (state.isHost) { showView("viewSetup"); renderSetup(); } else showWelcome();
}

boot();
