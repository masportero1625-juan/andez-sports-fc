// src/timelineEngine.js
// Motor determinista unificado de reproducción táctica (se ejecuta dentro de useFrame de Three.js)
import { getReleaseInfo, analyzeReleases, RELEASE_RULES } from './releaseProbe';
import { rollProfile } from './throwMath';
import { HOLDLIVE } from './holdRig';
export const ANIM_META = {
  pass:            { kind: 'release', eventAt: 0.18, rate: 1,    holdBone: null,        fade: 0.12 },
  short_pass:      { kind: 'release', eventAt: 0.18, rate: 1,    holdBone: null,        fade: 0.12 },
  kick_pass:       { kind: 'release', eventAt: 0.36, rate: 1,    holdBone: null,        fade: 0.14 },
  shoot:           { kind: 'release', eventAt: 0.38, rate: 1,    holdBone: null,        fade: 0.14 },
  power_shot:      { kind: 'release', eventAt: 0.40, rate: 1,    holdBone: null,        fade: 0.14 },
  shot_power:      { kind: 'release', eventAt: 0.40, rate: 1,    holdBone: null,        fade: 0.14 },
  strike_motion:   { kind: 'release', eventAt: 0.38, rate: 1,    holdBone: null,        fade: 0.14 },
  volley:          { kind: 'release', eventAt: 0.42, rate: 1,    holdBone: null,        fade: 0.14 },
  diving_shot:     { kind: 'release', eventAt: 0.44, rate: 1,    holdBone: null,        fade: 0.14 },
  header:          { kind: 'release', eventAt: 0.34, rate: 1,    holdBone: null,        fade: 0.14 },
  punt_kick:       { kind: 'release', eventAt: 0.48, rate: 1,    holdBone: 'handsMid',  fade: 0.18 },
  punt:            { kind: 'release', eventAt: 0.48, rate: 1,    holdBone: 'handsMid',  fade: 0.18 },
  goal_kick:       { kind: 'release', eventAt: 0.40, rate: 1,    holdBone: null,        fade: 0.16 },
  underhand_throw: { kind: 'release', eventAt: 0.44, rate: 1.45, holdBone: 'rightHand', fade: 0.10 },
  overhand_throw:  { kind: 'release', eventAt: 0.50, rate: 1,    holdBone: 'rightHand', fade: 0.18 },
  short_throw:     { kind: 'release', eventAt: 0.50, rate: 1,    holdBone: 'rightHand', fade: 0.18 },
  long_throw:      { kind: 'release', eventAt: 0.52, rate: 1,    holdBone: 'rightHand', fade: 0.18 },
  throw_in:        { kind: 'release', eventAt: 0.50, rate: 1,    holdBone: 'handsMid',  fade: 0.18 },
  scoop_catch:     { kind: 'catch',   eventAt: 0.56, rate: 1,    holdBone: 'handsMid',  fade: 0.14 },
  aerial_catch:    { kind: 'catch',   eventAt: 0.46, rate: 1,    holdBone: 'handsMid',  fade: 0.14 },
  aerial_save:     { kind: 'catch',   eventAt: 0.48, rate: 1,    holdBone: 'handsMid',  fade: 0.14 },
  body_block:      { kind: 'catch',   eventAt: 0.45, rate: 1,    holdBone: 'handsMid',  fade: 0.14 },
  diving_low:      { kind: 'catch',   eventAt: 0.46, rate: 1,    holdBone: 'handsMid',  fade: 0.14 },
  defensive:       { kind: 'idle',    eventAt: 0,    rate: 1,    holdBone: 'handsMid',  fade: 0.18 },
  idle:            { kind: 'idle',    eventAt: 0,    rate: 1,    holdBone: 'handsMid',  fade: 0.18 },
  jog:             { kind: 'move',    eventAt: 0,    rate: 1,    holdBone: null,        fade: 0.16 },
  sprint:          { kind: 'move',    eventAt: 0,    rate: 1,    holdBone: null,        fade: 0.16 },
};

export const DEFAULT_ANIM_META = { kind: 'idle', eventAt: 0.45, rate: 1, holdBone: 'handsMid', fade: 0.18 };
export const metaOfPose = (pose) => ANIM_META[pose] || DEFAULT_ANIM_META;

export const CLIP_DUR_CACHE = Object.create(null);
export const CLIP_RAW_CACHE = Object.create(null);

export const PLAYBACK_MASTER = {
  active: false,
  T: 0,
  tl: null,
  speed: 1,
  loop: true,
  autoRecord: false,
  isPC: true,
  frames: [],
  ball: { pos: null, mode: 'REST', owner: null },
  ballState: { pieceKey: null, entryWorld: [0, 0.24, 0], enterT: 0, lastWorld: [0, 0.24, 0], fl: null },
  callbacks: {
    setObjects: null,
    setDrawings: null,
    onProgress: null,
    onComplete: null,
  },
};

export const eventTimeSec = (pose) => {
  const m = metaOfPose(pose);
  const manual = (typeof window !== 'undefined' && window.__GK_TUNE?.[pose]?.eventAt != null)
    ? window.__GK_TUNE[pose].eventAt
    : null;
  if (manual == null) {
    const meas = getReleaseInfo(pose);
    if (meas && Number.isFinite(meas.t)) return meas.t / (m.rate || 1);
  }
  const liveAt = manual != null ? manual : m.eventAt;
  const dur = CLIP_DUR_CACHE[pose] || 1.15;
  return (liveAt * dur) / (m.rate || 1);
};

export async function prewarmFramesClips(frames, { FBX_ANIMATIONS, loadFbxClip, getPlayableFbxClip }) {
  const poses = new Set(['defensive', 'idle', 'jog', 'sprint']);
  (frames || []).forEach((f) => {
    (f?.objects || []).forEach((o) => {
      if (o?.type === 'player' && o.animation) poses.add(o.animation);
    });
  });

  const tasks = [];
  for (const pose of poses) {
    for (const catKey of ['arquero', 'campo']) {
      const url = FBX_ANIMATIONS?.[catKey]?.[pose];
      if (!url) continue;
      tasks.push(
        loadFbxClip(url).then((raw) => {
          if (raw) {
            CLIP_RAW_CACHE[url] = raw;
            if (raw.duration && !CLIP_DUR_CACHE[pose]) {
              CLIP_DUR_CACHE[pose] = raw.duration;
            }
          }
        }).catch(() => {})
      );
    }
  }
  await Promise.all(tasks);

  try {
    analyzeReleases({
      poses: [...poses].filter((p) => RELEASE_RULES[p]),
      catOf: (pose) => (FBX_ANIMATIONS?.arquero?.[pose] ? 'arquero' : FBX_ANIMATIONS?.campo?.[pose] ? 'campo' : null),
      getClip: (cat, pose, probeRoot) => {
        const url = FBX_ANIMATIONS?.[cat]?.[pose];
        const raw = url ? CLIP_RAW_CACHE[url] : null;
        return raw ? getPlayableFbxClip(raw, url, probeRoot) : null;
      },
    });
  } catch (e) {
    console.warn('[release] análisis omitido:', e);
  }
}

export function compileTacticalTimeline(frames) {
  const clampV = (v, a, b) => Math.min(b, Math.max(a, v));
  const dist2 = (a, b) => Math.hypot((a?.x ?? 0) - (b?.x ?? 0), (a?.y ?? 0) - (b?.y ?? 0));
  const segs = [];
  const tracks = Object.create(null);
  const playing = Object.create(null);
  let T = 0;

  const pushClip = (id, pose, start) => {
    if (!id) return;
    const p = pose || 'defensive';
    if (playing[id] === p) return;
    (tracks[id] ??= []).push({ pose: p, start });
    playing[id] = p;
  };

  const getPlayers = (f) => (f?.objects || []).filter((o) => o.type === 'player');
  const getBall = (f) => (f?.objects || []).find((o) => o.type === 'ball');

  const f0Players = getPlayers(frames[0]);
  const f0Ball = getBall(frames[0]);
  const nearestTo = (list, pt) =>
    !pt ? null : list.reduce((best, p) => (!best || dist2(p, pt) < dist2(best, pt) ? p : best), null);

  let carry = f0Ball && (f0Ball.elevation ?? 0) >= 0.75 ? nearestTo(f0Players, f0Ball)?.id : null;

  for (let i = 0; i < frames.length - 1; i++) {
    const fA = frames[i];
    const fB = frames[i + 1];
    const pA = getPlayers(fA);
    const pB = getPlayers(fB);
    const bA = getBall(fA);
    const bB = getBall(fB);
    const dBall = bA && bB ? dist2(bA, bB) : 0;
    const seg = { i, t0: T, dur: 1.5, ball: [], fromF: fA, toF: fB };

    if (bA && bB && dBall > 1.5) {
      const passer =
        pA.find((p) => metaOfPose(p.animation).kind === 'release') ||
        pA.find((p) => p.id === carry) ||
        nearestTo(pA, bA);
      const passerB = pB.find((p) => p.id === passer?.id);
      const releasePose =
        metaOfPose(passer?.animation).kind === 'release'
          ? passer.animation
          : metaOfPose(passerB?.animation).kind === 'release'
            ? passerB.animation
            : passer?.animation;
      const candReceivers = pB.filter((p) => p.id !== passer?.id);
      const receiver =
        candReceivers.find((p) => metaOfPose(p.animation).kind === 'catch') ||
        nearestTo(candReceivers, bB);

      const mP = metaOfPose(releasePose);
      const mR = metaOfPose(receiver?.animation);
      const isAerialCatch = receiver?.animation === 'aerial_catch' || receiver?.animation === 'aerial_save';
      const isAir = fB?.ballLob === true || isAerialCatch || (bA?.elevation ?? 0) >= 3.0 || (bB?.elevation ?? 0) >= 3.0;
      const flight = clampV(dBall / (isAir ? 8.8 : 9.2), isAerialCatch ? 1.45 : 0.78, 2.20);

      const relClipDur = (CLIP_DUR_CACHE[releasePose] || 1.15) / (mP.rate || 1);
      const tRel = Math.max(0.18, eventTimeSec(releasePose) - 0.045);
      const tArr = tRel + flight;
      const startP = Math.max(0, tRel - eventTimeSec(releasePose));
      const catchInfo = receiver && mR.kind === 'catch' ? getReleaseInfo(receiver.animation) : null;
      const catchDur = (CLIP_DUR_CACHE[receiver?.animation] || 1.65) / (mR.rate || 1);
      const catchLead = mR.kind === 'catch'
        ? (catchInfo ? catchInfo.t : (isAerialCatch ? catchDur * 0.62 : Math.min(flight * 0.56, eventTimeSec(receiver?.animation))))
        : 0;
      const startR = Math.max(0.05, tArr - catchLead);
      seg.dur = Math.max(1.25, tArr + 0.35);

      pA.forEach((p) => {
        const endP = pB.find((q) => q.id === p.id) || p;
        const moveD = dist2(p, endP);
        if (passer && p.id === passer.id) {
          const rPose = releasePose || 'short_pass';
          pushClip(p.id, rPose, T + startP);
          pushClip(p.id, 'defensive', T + startP + relClipDur);
        } else if (receiver && p.id === receiver.id && mR.kind === 'catch') {
          pushClip(p.id, 'defensive', T);
          pushClip(p.id, endP.animation, T + startR);
        } else if (moveD > 0.6) {
          pushClip(p.id, moveD > 16 ? 'sprint' : 'jog', T);
        } else {
          pushClip(p.id, p.animation || endP.animation || 'defensive', T);
        }
      });

      const heldBone = mP.holdBone;
      seg.ball = [
        heldBone && passer
          ? { type: 'HOLD', owner: passer.id, bone: heldBone, pose: releasePose, t0: 0, t1: tRel }
          : { type: 'REST', pos: bA, t0: 0, t1: tRel },
        { type: 'FLIGHT', from: bA, to: bB, air: isAir, t0: tRel, t1: tArr, passer: passer?.id, catchPose: receiver?.animation, v0: getReleaseInfo(releasePose)?.v0 },
        receiver && mR.kind === 'catch' && mR.holdBone
          ? { type: 'HOLD', owner: receiver.id, bone: mR.holdBone, t0: tArr, t1: seg.dur }
          : { type: 'REST', pos: bB, t0: tArr, t1: seg.dur },
      ];
      carry = receiver && mR.kind === 'catch' ? receiver.id : null;
    } else {
      seg.dur = 0.95;
      pA.forEach((p) => {
        const endP = pB.find((q) => q.id === p.id) || p;
        const moveD = dist2(p, endP);
        if (moveD > 0.6) {
          pushClip(p.id, moveD > 16 ? 'sprint' : 'jog', T);
        } else if (metaOfPose(p.animation).kind === 'catch') {
          pushClip(p.id, endP.animation || 'defensive', T + 0.52);
        } else {
          pushClip(p.id, endP.animation || p.animation || 'defensive', T);
        }
      });

      const owner =
        carry ||
        pA.find((p) => metaOfPose(p.animation).kind === 'catch')?.id ||
        (bB && (bB.elevation ?? 0) >= 0.75 ? nearestTo(pB, bB)?.id : null);

      const ownerObj = owner ? pB.find((p) => p.id === owner) || pA.find((p) => p.id === owner) : null;
      const bone = ownerObj ? metaOfPose(ownerObj.animation).holdBone || 'handsMid' : 'handsMid';
      carry = owner || carry;

      seg.ball =
        owner && bB
          ? [{ type: 'HOLD', owner, bone, t0: 0, t1: seg.dur }]
          : bB
            ? [{ type: 'REST', pos: bB, t0: 0, t1: seg.dur }]
            : [];
    }

    T += seg.dur;
    segs.push(seg);
  }

  const lastF = frames[frames.length - 1];
  const lastP = getPlayers(lastF);
  const lastB = getBall(lastF);
  const outroDur = clampV(
    Math.max(
      0,
      ...lastP.map((p) => {
        const m = metaOfPose(p.animation);
        const dur = CLIP_DUR_CACHE[p.animation] || 1.0;
        return ((1 - m.eventAt) * dur) / (m.rate || 1);
      })
    ),
    0.55,
    0.90
  );
  lastP.forEach((p) => pushClip(p.id, metaOfPose(p.animation).kind === 'release' ? 'defensive' : (p.animation || 'defensive'), T));
  const lastOwnerObj = carry ? lastP.find((p) => p.id === carry) : null;
  segs.push({
    i: frames.length - 1,
    t0: T,
    dur: outroDur,
    fromF: lastF,
    toF: lastF,
    ball:
      carry && lastB
        ? [{ type: 'HOLD', owner: carry, bone: metaOfPose(lastOwnerObj?.animation).holdBone || 'handsMid', t0: 0, t1: outroDur }]
        : lastB
          ? [{ type: 'REST', pos: lastB, t0: 0, t1: outroDur }]
          : [],
  });
  T += outroDur;

  return { segs, tracks, total: T };
}

export const segAtTime = (tl, t) => {
  for (let k = tl.segs.length - 1; k >= 0; k--) {
    if (t >= tl.segs[k].t0) return tl.segs[k];
  }
  return tl.segs[0];
};

// Avance maestro ejecutado en el mismo ciclo useFrame de Three.js (sin desfase entre mano y balón)
export function stepPlaybackInFrame(delta) {
  const pm = PLAYBACK_MASTER;
  if (!pm.active || !pm.tl) return;

  const dt = Math.min(delta, 0.05);
  pm.T += dt * (pm.speed || 1);

  if (pm.T >= pm.tl.total) {
    if (pm.loop && !pm.autoRecord) {
      pm.T = 0;
      pm.ballState.pieceKey = null;
      pm.ballState.fl = null;
      if (pm.frames[0]?.drawings && pm.callbacks.setDrawings) {
        pm.callbacks.setDrawings(JSON.parse(JSON.stringify(pm.frames[0].drawings)));
      }
    } else {
      pm.T = pm.tl.total;
      pm.active = false;
      if (pm.callbacks.onComplete) pm.callbacks.onComplete(pm.autoRecord);
      return;
    }
  }

  const smooth = (x) => x * x * (3 - 2 * x);
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const lerp = (a, b, k) => a + (b - a) * k;
  const toWorldField = (obj2d) => {
    if (pm.isPC) return [(obj2d?.x ?? 52.5) - 52.5, Math.max(0.24, obj2d?.elevation ?? 0.24), (obj2d?.y ?? 34) - 34];
    return [52.5 - (obj2d?.y ?? 34), Math.max(0.24, obj2d?.elevation ?? 0.24), (obj2d?.x ?? 52.5) - 34];
  };

  const T = pm.T;
  const seg = segAtTime(pm.tl, T);
  const localT = T - seg.t0;
  const rawT = clamp01(localT / Math.max(0.05, seg.dur));
  const easeT = smooth(rawT);

  if (pm.callbacks.onProgress) {
    pm.callbacks.onProgress(seg.i, rawT, pm.tl.segs.length);
  }

  const bs = pm.ballState;
  const piece = seg.ball.find((p) => localT >= p.t0 && localT < p.t1) || seg.ball[seg.ball.length - 1];
  if (piece) {
    const pKey = `${seg.i}:${piece.type}:${piece.t0}`;
    if (pKey !== bs.pieceKey) {
      bs.pieceKey = pKey;
      bs.entryWorld = [...bs.lastWorld];
      bs.enterT = T;
      bs.fl = null;
      if (piece.type === 'HOLD') {
        pm.ball.enterT = T;
        pm.ball.entryPos = [...bs.lastWorld];
        pm.ball.bone = piece.bone || 'handsMid';
        pm.ball.pose = piece.pose || null;
        pm.ball.vel = null;
        pm.ball.hLast = null;
      } else if (piece.type === 'FLIGHT' && !piece.air && pm.ball.mode === 'HOLD' && pm.ball.owner === piece.passer) {
        const bp = pm.ball;
        const a = [...(bp.pos || bs.lastWorld)];
        const b0 = toWorldField(piece.to);
        const ddx = b0[0] - a[0], ddz = b0[2] - a[2];
        const D = Math.hypot(ddx, ddz);
        const dirX = D > 1e-6 ? ddx / D : 0, dirZ = D > 1e-6 ? ddz / D : 1;
        const hv = bp.vel ? Math.max(0, bp.vel[0] * dirX + bp.vel[2] * dirZ) : (piece.v0 ?? null);
        const Tf = Math.max(0.2, seg.t0 + piece.t1 - T);
        bs.entryWorld = a;
        bs.fl = { a, dirX, dirZ, D, Tf, t0: T, vHand: hv, prof: rollProfile(D, Tf, hv) };
      }
    }

    let targetW = bs.lastWorld;
    if (piece.type === 'HOLD') {
      targetW = pm.ball.pos || bs.lastWorld;
    } else if (piece.type === 'FLIGHT' && bs.fl) {
   const f = bs.fl;
   const tau = (T - f.t0) + dt;
   const vStart = Math.max(f.D / Math.max(0.15, f.Tf), f.vHand || 0);
   const sd = Math.min(f.D, vStart * tau + (f.D - vStart * tau) * (tau / Math.max(0.15, f.Tf)));
   const kd = Math.min(1, tau / 0.08);
   const drop = 1 - kd * kd * (3 - 2 * kd);
   } else if (piece.type === 'FLIGHT') {
      const u = clamp01((localT - piece.t0) / Math.max(0.05, piece.t1 - piece.t0));
      const a = bs.entryWorld;
      const b = toWorldField(piece.to);
      const isAerial = piece.catchPose === 'aerial_catch' || piece.catchPose === 'aerial_save';
      const catchInfo = isAerial ? getReleaseInfo(piece.catchPose) : null;
      const dist = Math.hypot(b[0] - a[0], b[2] - a[2]);

      let y;
      let endX = b[0], endZ = b[2];
      if (isAerial) {
        const gkHands = pm.livePalms && piece.owner ? pm.livePalms[piece.owner] : null;
        if (gkHands) {
          endX = lerp(b[0], gkHands[0], u);
          endZ = lerp(b[2], gkHands[2], u);
        }
        const y0 = a[1];
        const y1 = gkHands ? gkHands[1] : 2.15;
        const apexBoost = Math.min(0.65, dist * 0.02);
        y = lerp(y0, y1, u) + Math.sin(Math.PI * u) * apexBoost;
        } else {
        const arc = piece.air ? Math.min(3.6, Math.max(1.1, dist * 0.20)) : 0;
        const baseY = lerp(a[1], b[1], piece.air ? u : 1 - Math.pow(1 - u, 5));
        y = baseY + (piece.air ? Math.sin(Math.PI * u) * arc : 0);
      }
      targetW = [lerp(a[0], endX, u), y, lerp(a[2], endZ, u)];
      
    } else {
      targetW = toWorldField(piece.pos);
      targetW[1] = 0.24;
    }

    bs.lastWorld = targetW;
    if (piece.type !== 'HOLD') pm.ball.pos = targetW;
    pm.ball.mode = piece.type;
    pm.ball.owner = piece.owner || null;
  }

  if (pm.callbacks.setObjects) {
    const fromObjs = seg.fromF?.objects || [];
    const toObjs = seg.toF?.objects || [];
    const toBall2d = toObjs.find((o) => o.type === 'ball');
    const otherPlayers = toObjs.filter((o) => o.type === 'player');

    const interpObjs = toObjs.map((targetObj) => {
      const startObj = fromObjs.find((o) => o.id === targetObj.id) || targetObj;
      const nx = (startObj.x ?? 0) + ((targetObj.x ?? 0) - (startObj.x ?? 0)) * easeT;
      const ny = (startObj.y ?? 0) + ((targetObj.y ?? 0) - (startObj.y ?? 0)) * easeT;
      let rotDeg = targetObj.rotation ?? startObj.rotation ?? 0;

      if (targetObj.type === 'player') {
        const rival = otherPlayers.find((p) => p.id !== targetObj.id);
        const aimTarget =
          toBall2d && Math.hypot((toBall2d.x ?? 0) - nx, (toBall2d.y ?? 0) - ny) > 1.5
            ? toBall2d
            : rival;

        if (aimTarget) {
          const fdx = (aimTarget.x ?? 0) - nx;
          const fdy = (aimTarget.y ?? 0) - ny;
          if (Math.hypot(fdx, fdy) > 0.35) {
            const targetDeg = (Math.atan2(fdy, fdx) * 180) / Math.PI;
            const startDeg = startObj.rotation ?? targetDeg;
            const diff = ((targetDeg - startDeg + 540) % 360) - 180;
            rotDeg = startDeg + diff * smooth(clamp01(rawT / 0.30));
          }
        }
      }

      const track = pm.tl.tracks[targetObj.id];
      let activePose = targetObj.animation || startObj.animation || 'defensive';
      if (track && track.length > 0) {
        for (let n = track.length - 1; n >= 0; n--) {
          if (T >= track[n].start) { activePose = track[n].pose; break; }
        }
      }

      return { ...targetObj, x: nx, y: ny, rotation: rotDeg, animation: activePose };
    });

    pm.callbacks.setObjects(interpObjs);
  }
}
