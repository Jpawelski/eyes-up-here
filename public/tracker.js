// Camera eye and head tracking. Everything runs in the browser; no video leaves the device.
const VISION = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
const MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Measurements of one face: where the irises sit in the eyes, and how the head is turned. */
export function faceFeatures(lm) {
  const dist = (a, b) => Math.hypot(lm[a].x - lm[b].x, lm[a].y - lm[b].y);
  const lW = dist(33, 133) || 0.01, rW = dist(362, 263) || 0.01;
  const openness = (dist(159, 145) / lW + dist(386, 374) / rW) / 2;
  const lC = { x: (lm[33].x + lm[133].x) / 2, y: (lm[33].y + lm[133].y) / 2 };
  const rC = { x: (lm[362].x + lm[263].x) / 2, y: (lm[362].y + lm[263].y) / 2 };
  const irisX = ((lm[468].x - lC.x) / lW + (lm[473].x - rC.x) / rW) / 2;
  const irisY = ((lm[468].y - lC.y) / lW + (lm[473].y - rC.y) / rW) / 2;
  const nose = lm[1];
  const faceW = dist(234, 454) || 0.01, faceH = dist(10, 152) || 0.01;
  const yaw = (nose.x - (lm[234].x + lm[454].x) / 2) / faceW;
  const pitch = (nose.y - (lm[10].y + lm[152].y) / 2) / faceH;
  return { vec: [irisX, irisY, yaw, pitch, nose.x - 0.5, nose.y - 0.5], openness, irisY, yaw };
}

/** Ridge regression from face measurements to a point on the screen. */
export function fitGaze(observations, lambda = 0.02) {
  const n = observations.length, d = observations[0].vec.length;
  const means = Array(d).fill(0), stds = Array(d).fill(1);
  for (let j = 0; j < d; j++) {
    means[j] = observations.reduce((s, o) => s + o.vec[j], 0) / n;
    stds[j] = Math.sqrt(observations.reduce((s, o) => s + (o.vec[j] - means[j]) ** 2, 0) / n) || 1e-4;
  }
  const norm = (vec) => [1, ...vec.map((v, j) => (v - means[j]) / stds[j])];
  const X = observations.map((o) => norm(o.vec));
  const size = d + 1;
  const solve = (targets) => {
    const A = Array.from({ length: size }, () => Array(size + 1).fill(0));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < size; j++) {
        A[j][size] += X[i][j] * targets[i];
        for (let k = 0; k < size; k++) A[j][k] += X[i][j] * X[i][k];
      }
    }
    for (let j = 1; j < size; j++) A[j][j] += lambda * n;
    for (let col = 0; col < size; col++) {
      let pivot = col;
      for (let r = col + 1; r < size; r++) if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
      [A[col], A[pivot]] = [A[pivot], A[col]];
      const lead = A[col][col] || 1e-9;
      for (let k = col; k <= size; k++) A[col][k] /= lead;
      for (let r = 0; r < size; r++) {
        if (r === col) continue;
        const f = A[r][col];
        for (let k = col; k <= size; k++) A[r][k] -= f * A[col][k];
      }
    }
    return A.map((row) => row[size]);
  };
  const wx = solve(observations.map((o) => o.tx)), wy = solve(observations.map((o) => o.ty));
  const predict = (vec) => {
    const v = norm(vec);
    let x = 0, y = 0;
    for (let j = 0; j < size; j++) { x += v[j] * wx[j]; y += v[j] * wy[j]; }
    return { x, y };
  };
  const error = observations.reduce((s, o) => {
    const p = predict(o.vec);
    return s + Math.hypot(p.x - o.tx, p.y - o.ty);
  }, 0) / n;
  return { predict, error };
}

export function createTracker({ video, onTurn, onRoll, onFace }) {
  const state = {
    landmarker: null, stream: null, running: false,
    features: null, landmarks: null,
    model: null, offset: { x: 0, y: 0 }, gaze: null,
    observations: [], collecting: null,
    baseYaw: null, yawSamples: [], rollLimit: null, irisYSamples: [],
    turnArmed: true, lastTurn: 0, rollSince: 0, lastRoll: 0, lastVideoTime: -1,
  };

  async function start() {
    if (state.running) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("no-camera-api");
    state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 640, height: 480 } });
    video.srcObject = state.stream;
    await video.play();
    const { FaceLandmarker, FilesetResolver } = await import(VISION);
    const files = await FilesetResolver.forVisionTasks(`${VISION}/wasm`);
    const options = (delegate) => ({
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: "VIDEO",
      numFaces: 1,
    });
    try {
      state.landmarker = await FaceLandmarker.createFromOptions(files, options("GPU"));
    } catch {
      state.landmarker = await FaceLandmarker.createFromOptions(files, options("CPU"));
    }
    state.running = true;
    requestAnimationFrame(loop);
  }

  function stop() {
    state.running = false;
    state.stream?.getTracks().forEach((t) => t.stop());
    state.stream = null;
    state.features = null;
    state.gaze = null;
  }

  function loop(now) {
    if (!state.running) return;
    if (video.readyState >= 2 && video.currentTime !== state.lastVideoTime) {
      state.lastVideoTime = video.currentTime;
      let result = null;
      try { result = state.landmarker.detectForVideo(video, now); } catch { /* a dropped frame */ }
      const lm = result?.faceLandmarks?.[0];
      if (lm && lm.length > 473) {
        state.landmarks = lm;
        state.features = faceFeatures(lm);
        handleFrame(now);
      } else {
        state.landmarks = null;
        state.features = null;
      }
      onFace?.(state.landmarks);
    }
    requestAnimationFrame(loop);
  }

  function handleFrame(now) {
    const f = state.features;
    const eyesOpen = f.openness > 0.14;

    if (state.collecting && eyesOpen) {
      state.collecting.frames.push([...f.vec]);
      state.collecting.irisY.push(f.irisY);
      state.collecting.yaw.push(f.yaw);
    }

    // Until calibration gives a resting head position, learn one from the first second.
    if (state.baseYaw === null) {
      state.yawSamples.push(f.yaw);
      state.irisYSamples.push(f.irisY);
      if (state.yawSamples.length >= 25) {
        state.baseYaw = median(state.yawSamples);
        state.rollLimit ??= median(state.irisYSamples) - 0.13;
      }
    }

    if (state.baseYaw !== null && !state.collecting) {
      const turn = f.yaw - state.baseYaw;
      if (Math.abs(turn) < 0.07) state.turnArmed = true;
      if (state.turnArmed && Math.abs(turn) > 0.17 && now - state.lastTurn > 1200) {
        state.turnArmed = false;
        state.lastTurn = now;
        // The camera sees you mirrored: your right is the picture's left.
        onTurn?.(turn < 0 ? "right" : "left");
      }
      const rolling = eyesOpen && state.rollLimit !== null && f.irisY < state.rollLimit && Math.abs(turn) < 0.12;
      if (!rolling) state.rollSince = 0;
      else if (!state.rollSince) state.rollSince = now;
      else if (now - state.rollSince > 220 && now - state.lastRoll > 2000) {
        state.lastRoll = now;
        state.rollSince = 0;
        onRoll?.();
      }
    }

    if (state.model && eyesOpen) {
      const raw = state.model.predict(f.vec);
      const target = { x: clamp(raw.x - state.offset.x, -0.2, 1.2), y: clamp(raw.y - state.offset.y, -0.2, 1.2) };
      if (!state.gaze) state.gaze = target;
      else {
        // Steady while staring, quick when the eyes jump.
        const jump = Math.hypot(target.x - state.gaze.x, target.y - state.gaze.y);
        const alpha = clamp(0.07 + jump * 1.6, 0.07, 0.6);
        state.gaze = { x: state.gaze.x + (target.x - state.gaze.x) * alpha, y: state.gaze.y + (target.y - state.gaze.y) * alpha };
      }
    }
  }

  /** Watches the face for a moment while the person stares at one calibration dot. */
  function capture(tx, ty, ms = 700) {
    return new Promise((resolve) => {
      state.collecting = { frames: [], irisY: [], yaw: [] };
      setTimeout(() => {
        const got = state.collecting;
        state.collecting = null;
        if (got.frames.length < 5) return resolve(false);
        for (const vec of got.frames) state.observations.push({ vec, tx, ty, irisY: vec[1] });
        state.yawSamples.push(...got.yaw);
        resolve(true);
      }, ms);
    });
  }

  function resetCalibration() {
    state.observations = [];
    state.model = null;
    state.gaze = null;
    state.offset = { x: 0, y: 0 };
  }

  function finishCalibration() {
    if (state.observations.length < 30) return null;
    state.model = fitGaze(state.observations);
    state.baseYaw = median(state.observations.map((o) => o.vec[2]));
    // An eye roll has to go clearly higher than looking at the top of the screen did.
    const top = state.observations.filter((o) => o.ty < 0.3).map((o) => o.irisY);
    if (top.length) state.rollLimit = median(top) - 0.05;
    return state.model.error;
  }

  function recenter() {
    if (!state.model || !state.features) return false;
    const raw = state.model.predict(state.features.vec);
    state.offset = { x: raw.x - 0.5, y: raw.y - 0.5 };
    state.baseYaw = state.features.yaw;
    return true;
  }

  return {
    start, stop, capture, resetCalibration, finishCalibration, recenter,
    get running() { return state.running; },
    get calibrated() { return !!state.model; },
    get hasFace() { return !!state.features; },
    get gaze() { return state.features ? state.gaze : null; },
  };
}

function median(list) {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
