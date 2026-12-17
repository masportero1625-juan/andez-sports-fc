// src/releaseProbe.js
// Mide, en la trayectoria REAL de la mano del clip, el instante de suelta y el eje de la palma.
// Trabaja con una copia del esqueleto FUERA de la escena (no toca a los jugadores visibles) y se ejecuta
// UNA vez por acción durante el prewarm. Si algo falla, el motor sigue con eventAt (comportamiento actual).
import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils';
import { calibrateHoldRig, solveHold } from './holdRig';
import { detectRelease, pickPalmAxis } from './throwMath';

// Regla de suelta por acción:
//   'lowest'    -> péndulo (saque bajo): el balón sale cuando la palma llega al punto más bajo
//   'peakSpeed' -> lanzamiento: el balón sale en el pico de velocidad de la mano
//   'peakHands' -> atrapado aéreo: el balón llega al punto más alto de ambas palmas
// axis: 'up' (la palma SOSTIENE el balón) | 'velocity' (la palma EMPUJA el balón)
export const RELEASE_RULES = {
  underhand_throw: { rule: 'lowest', axis: 'up' },
  overhand_throw: { rule: 'peakSpeed', axis: 'velocity' },
  aerial_catch: { rule: 'peakHands' },
  aerial_save: { rule: 'peakHands' },
};

export const RELEASE_DATA = Object.create(null);   // pose -> { ok, t, tBack, v0, yRel, dur, axisLocal, ... }
const SOURCES = Object.create(null);               // categoria -> { scene, scale, footY }
const PROBES = Object.create(null);

if (typeof window !== 'undefined') window.__RELEASE_DEBUG = RELEASE_DATA;

export const getReleaseInfo = (pose) => {
  const d = pose ? RELEASE_DATA[pose] : null;
  return d && d.ok ? d : null;
};

// GLBPlayer registra de dónde clonar (misma escala y mismo desplazamiento de pies que el jugador visible)
export function registerReleaseSource(cat, scene, scale, footY) {
  if (!SOURCES[cat] && scene && scale) SOURCES[cat] = { scene, scale: [scale[0], scale[1], scale[2]], footY: footY || 0 };
}

const boneByName = (root, name) => {
  let f = null;
  root.traverse((o) => {
    if (!f && o.isBone && (o.name || '').replace(/^mixamorig[:_]?/i, '') === name) f = o;
  });
  return f;
};

function buildProbe(cat) {
  if (PROBES[cat] !== undefined) return PROBES[cat];
  const src = SOURCES[cat];
  if (!src) return null;                                   // no se cachea: puede registrarse más tarde
  PROBES[cat] = null;
  try {
    const root = SkeletonUtils.clone(src.scene);
    root.position.set(0, src.footY, 0);
    root.rotation.set(0, 0, 0);
    root.scale.set(src.scale[0], src.scale[1], src.scale[2]);
    let skel = null;
    root.traverse((o) => { if (o.isSkinnedMesh && o.skeleton && !skel) skel = o.skeleton; });
    if (!skel) return null;
    root.updateMatrixWorld(true);
    const hold = calibrateHoldRig(root, skel);
    if (!hold?.rpalm) return null;

    // "Adelante" del personaje en la pose de bind: talón (pie) -> punta
    let fwd = [0, 1];
    const foot = boneByName(root, 'LeftFoot'), toe = boneByName(root, 'LeftToeBase');
    if (foot && toe) {
      const a = foot.getWorldPosition(new THREE.Vector3()), b = toe.getWorldPosition(new THREE.Vector3());
      const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz);
      if (l > 1e-4) fwd = [dx / l, dz / l];
    }
    PROBES[cat] = { root, mixer: new THREE.AnimationMixer(root), hold, fwd };
  } catch (e) {
    console.warn('[release] no se pudo crear la sonda', cat, e);
    PROBES[cat] = null;
  }
  return PROBES[cat];
}

const AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

function sampleClip(probe, clip, N = 96) {
  const { root, mixer, hold } = probe;
  const rp = hold.rpalm;
  const f = rp.fingerLocal;
  // candidatos a "normal de la palma": ejes locales que NO son la dirección de los dedos
  const cands = AXES.filter((a) => Math.abs(a[0] * f.x + a[1] * f.y + a[2] * f.z) < 0.6).map((a) => ({ local: a, dirs: [] }));

  const act = mixer.clipAction(clip, root);
  act.reset();
  act.setLoop(THREE.LoopOnce, 1);
  act.clampWhenFinished = true;
  act.enabled = true;
  act.setEffectiveWeight(1);
  act.play();

  const dur = clip.duration || 1;
  const S = { t: [], p: [], fwd: probe.fwd };
  const v = new THREE.Vector3(), d = new THREE.Vector3();
  for (let i = 0; i <= N; i++) {
    const t = (dur * i) / N;
    act.time = Math.min(t, dur - 1e-4);
    mixer.update(0);
    root.updateMatrixWorld(true);
    v.copy(rp.pCenterLocal);
    rp.hand.localToWorld(v);
    S.t.push(t);
    S.p.push([v.x, v.y, v.z]);
    for (const c of cands) {
      d.set(c.local[0], c.local[1], c.local[2]).transformDirection(rp.hand.matrixWorld);
      c.dirs.push([d.x, d.y, d.z]);
    }
  }
  act.stop();
  mixer.uncacheAction(clip, root);
  return { S, cands };
}

// poses: lista de poses usadas | catOf(pose) -> 'arquero' | 'campo' | null | getClip(cat, pose, probeRoot) -> AnimationClip | null
export function analyzeReleases({ poses, catOf, getClip }) {
  for (const pose of poses) {
    const cfg = RELEASE_RULES[pose];
    if (!cfg || RELEASE_DATA[pose]) continue;
    try {
      const cat = catOf(pose);
      const probe = cat ? buildProbe(cat) : null;
      if (!probe) continue;
      const clip = getClip(cat, pose, probe.root);
      if (!clip) continue;
      if (cfg.rule === 'peakHands') {
        const act = probe.mixer.clipAction(clip, probe.root);
        act.reset();
        act.setLoop(THREE.LoopOnce, 1);
        act.clampWhenFinished = true;
        act.enabled = true;
        act.setEffectiveWeight(1);
        act.play();

        const dur = clip.duration || 1;
        const center = new THREE.Vector3();
        let maxY = -Infinity;
        let tPeak = dur * 0.46;
        let bestPos = [0, 2.2, 0];

        for (let i = 0; i <= 96; i++) {
          const t = (dur * i) / 96;
          act.time = Math.min(t, dur - 1e-4);
          probe.mixer.update(0);
          probe.root.updateMatrixWorld(true);
          if (solveHold(probe.hold, 0.24, 0, null, center) && center.y > maxY) {
            maxY = center.y;
            tPeak = t;
            bestPos = [center.x, center.y, center.z];
          }
        }
        act.stop();
        probe.mixer.uncacheAction(clip, probe.root);

        RELEASE_DATA[pose] = {
          ok: true,
          t: tPeak,
          yCatch: maxY,
          catchOffset: bestPos, // [x, y, z] relativo al origen del arquero en el instante del atrapado
          dur,
        };
        console.info(
          `[catch] ${pose}: pico manos=${tPeak.toFixed(3)}s (${((tPeak / dur) * 100).toFixed(0)}% del clip) altura_manos=${maxY.toFixed(2)}m`
        );
        continue;
      }
      const { S, cands } = sampleClip(probe, clip);
      const det = detectRelease(S, cfg.rule);
      if (!det.ok) { console.warn(`[release] ${pose}: ${det.why}; se mantiene eventAt`); continue; }
      const from = cfg.axis === 'up' ? det.iBack : Math.max(det.iBack, det.iRel - 3);
      const ax = pickPalmAxis(cands, from, det.iRel, cfg.axis, det.vhat);
      RELEASE_DATA[pose] = {
        ok: true, t: det.tRel, tBack: det.tBack, v0: det.v0, yRel: det.yRel, dur: clip.duration,
        axisLocal: ax.confident ? ax.local : null, axisScore: ax.score, axisMargin: ax.margin,
      };
      console.info(
        `[release] ${pose}: suelta=${det.tRel.toFixed(3)}s (${((det.tRel / clip.duration) * 100).toFixed(0)}% del clip) ` +
        `extensión trasera=${det.tBack.toFixed(3)}s v0=${det.v0.toFixed(2)} m/s y_palma=${det.yRel.toFixed(2)} ` +
        `eje palma=${ax.confident ? '[' + ax.local + ']' : 'sin confianza (respaldo vertical)'} (score ${ax.score.toFixed(2)}, margen ${ax.margin.toFixed(2)})`
      );
    } catch (e) {
      console.warn(`[release] ${pose}: análisis omitido`, e);
    }
  }
}
