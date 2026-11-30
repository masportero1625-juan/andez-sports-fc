import * as THREE from 'three';

export const HOLD_TUNE = {
  PALM_ADVANCE: 0.14, // metros hacia las palmas/dedos desde el centro de las muñecas (0.14m = centro de palmas)
  PALM_LIFT: 0.04,    // leve elevación para que el balón quede abrazado dentro de los guantes
  TORSO_K: 0.25,      // radio de protección del pecho
  BODY_RAMP: 0.45,    // transición suave hacia el pecho al incorporarse
  BLEND: 0.0,         // cero rebote al contacto
};

export const HOLDLIVE = {
  active: false,
  ownerId: null,
  bone: 'handsMid',
  t0: 0,
  entryPos: [0, 0.24, 0],
  lastPos: [0, 0.24, 0],
};

export const PLAYER_HOLD_RIGS = new Map();
export const HOLD_QA = { frames: 0, back: 0 };

const smooth = (x) => x * x * (3 - 2 * x);
const findBoneFlex = (root, token, exclude = []) => {
  let f = null;
  const tok = token.toLowerCase();
  root.traverse((o) => {
    if (f || !o.isBone) return;
    const nm = (o.name || '').toLowerCase();
    if (!nm.includes(tok)) return;
    if (exclude.some((ex) => nm.includes(ex))) return;
    f = o;
  });
  return f;
};
const wp = (o) => o.getWorldPosition(new THREE.Vector3());

export function calibrateHoldRig(root, skeleton) {
  if (!root || !skeleton) return null;
  const palms = {};

  for (const side of ['Right', 'Left']) {
    const hand = findBoneFlex(root, side + 'Hand', ['thumb', 'index', 'middle', 'ring', 'pinky']);
    if (!hand) continue;
    const mid = findBoneFlex(root, side + 'HandMiddle1') ?? hand.children.find((c) => c.isBone);
    const forearm = findBoneFlex(root, side + 'ForeArm');
    palms[side] = { hand, mid, forearm };
  }

  const hips = findBoneFlex(root, 'Hips');
  const neck = findBoneFlex(root, 'Neck') ?? findBoneFlex(root, 'Spine2');
  const lA = findBoneFlex(root, 'LeftArm');
  const rA = findBoneFlex(root, 'RightArm');
  const shoulder = lA && rA ? wp(lA).distanceTo(wp(rA)) : 0;

  return { palms, hips, neck, torsoR: HOLD_TUNE.TORSO_K * shoulder };
}

const _hR = new THREE.Vector3();
const _hL = new THREE.Vector3();
const _dirR = new THREE.Vector3();
const _dirL = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _q = new THREE.Vector3();
const _ab = new THREE.Vector3();

function handPalmPoint(s, outPos, outDir) {
  s.hand.getWorldPosition(outPos);
  if (s.mid) {
    s.mid.getWorldPosition(_tmp);
    outDir.copy(_tmp).sub(outPos);
  } else if (s.forearm) {
    s.forearm.getWorldPosition(_tmp);
    outDir.copy(outPos).sub(_tmp);
  } else {
    outDir.set(0, 0, 1);
  }
  if (outDir.lengthSq() > 1e-6) outDir.normalize();
  outPos.addScaledVector(outDir, HOLD_TUNE.PALM_ADVANCE);
  outPos.y += HOLD_TUNE.PALM_LIFT;
}

export function solveHold(h, ballR, age, out, center) {
  if (!h?.palms?.Right || !h?.palms?.Left) return false;

  handPalmPoint(h.palms.Right, _hR, _dirR);
  handPalmPoint(h.palms.Left, _hL, _dirL);

  center.copy(_hR).add(_hL).multiplyScalar(0.5);

  if (out) {
    (out.palmR ??= new THREE.Vector3()).copy(_hR);
    (out.palmL ??= new THREE.Vector3()).copy(_hL);
    (out.ballOnR ??= new THREE.Vector3()).copy(_hR);
    (out.ballOnL ??= new THREE.Vector3()).copy(_hL);
    if (Array.isArray(out.palmsBall)) {
      out.palmsBall[0] = center.x;
      out.palmsBall[1] = center.y;
      out.palmsBall[2] = center.z;
    }
  }

  // Protección suave anti-torso al incorporarse
  if (h.hips && h.neck && h.torsoR > 0) {
    const w = smooth(Math.min(1, age / HOLD_TUNE.BODY_RAMP));
    if (w > 0) {
      h.hips.getWorldPosition(_a);
      h.neck.getWorldPosition(_b);
      _ab.copy(_b).sub(_a);
      const u = THREE.MathUtils.clamp(_q.copy(center).sub(_a).dot(_ab) / (_ab.lengthSq() || 1e-6), 0, 1);
      _q.copy(_a).addScaledVector(_ab, u);
      const d = center.distanceTo(_q);
      const min = h.torsoR + ballR * 0.85;
      if (d < min && d > 1e-5) {
        const pushed = _q.clone().add(center.clone().sub(_q).setLength(min));
        center.lerp(pushed, w);
      }
    }
  }

  center.y = Math.max(0.24, center.y);
  return true;
}

export function measureBallRadius(ballObject3D) {
  if (!ballObject3D) return 0.24;
  const box = new THREE.Box3().setFromObject(ballObject3D);
  const r = (box.max.y - box.min.y) / 2;
  return r > 0.05 && r < 2 ? r : 0.24;
}

export function reportHoldQA() {
  const { frames, back } = HOLD_QA;
  console.log(`[HOLD QA] frames en HOLD: ${frames} | del lado del dorso: ${back} (${frames ? ((100 * back) / frames).toFixed(1) : 0}%)`);
  HOLD_QA.frames = 0;
  HOLD_QA.back = 0;
}

export function createHoldGizmo(scene) {
  const mk = (color) => new THREE.Mesh(
    new THREE.SphereGeometry(0.04, 12, 12),
    new THREE.MeshBasicMaterial({ color, depthTest: false })
  );
  const pR = mk(0x00ff00);
  const pL = mk(0x00ff00);
  const cB = mk(0xff0000);
  [pR, pL, cB].forEach((o) => { o.renderOrder = 999; scene.add(o); });
  return (out, center) => {
    if (!out?.palmR) return;
    pR.position.copy(out.palmR);
    pL.position.copy(out.palmL ?? out.palmR);
    cB.position.copy(center);
  };
}
