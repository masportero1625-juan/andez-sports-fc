import * as THREE from 'three';

export const HOLD_TUNE = {
  PALM_T: 0.6,      // 0 = muñeca, 1 = nudillo del dedo medio
  SKIN: 0.20,       // medio grosor de la mano como fracción del largo muñeca->nudillo
  SIGN: -1,         // normal hacia el interior de las palmas (confirmado en captura)
  UP_ASSIST: 0.12,  // mantiene las palmas orientadas hacia arriba durante todo el arco de subida
  TORSO_K: 0.26,    // radio de torso ajustado para evitar empuje brusco cuando el arquero está inclinado
  BODY_RAMP: 0.55,  // activa el anti-torso recién cuando el arquero ya enderezó el tronco
  BLEND: 0.06,      // acople inmediato al contacto sin arrastrar el balón desde el césped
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
const strip = (n) => (n || '').replace(/^mixamorig[:_]?/i, '');
const findBone = (root, name) => {
  let f = null;
  root.traverse((o) => { if (!f && o.isBone && strip(o.name) === name) f = o; });
  return f;
};
const wp = (o) => o.getWorldPosition(new THREE.Vector3());

export function calibrateHoldRig(root, skeleton) {
  if (!root || !skeleton) return null;
  skeleton.pose();
  root.updateMatrixWorld(true);
  const T = HOLD_TUNE;
  const palms = {};

  for (const side of ['Right', 'Left']) {
    const hand = findBone(root, side + 'Hand');
    const mid = findBone(root, side + 'HandMiddle1') ?? hand?.children.find((c) => c.isBone);
    if (!hand || !mid) continue;

    const hP = wp(hand);
    const mP = wp(mid);
    const len = hP.distanceTo(mP);
    const finger = mP.clone().sub(hP).normalize();

    const n = new THREE.Vector3(0, -1, 0);
    n.addScaledVector(finger, -n.dot(finger)).normalize();

    const surf = hP.clone().lerp(mP, T.PALM_T).addScaledVector(n, T.SKIN * len);
    const inv = hand.matrixWorld.clone().invert();

    palms[side] = {
      hand,
      pLocal: surf.applyMatrix4(inv),
      nLocal: n.clone().transformDirection(inv),
    };
  }

  const hips = findBone(root, 'Hips');
  const neck = findBone(root, 'Neck') ?? findBone(root, 'Spine2');
  const lA = findBone(root, 'LeftArm');
  const rA = findBone(root, 'RightArm');
  const shoulder = lA && rA ? wp(lA).distanceTo(wp(rA)) : 0;

  return { palms, hips, neck, torsoR: T.TORSO_K * shoulder };
}

const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _acc = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _q = new THREE.Vector3();
const _ab = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

export function solveHold(h, ballR, age, out, center) {
  if (!h) return false;
  const T = HOLD_TUNE;
  let k = 0;
  _acc.set(0, 0, 0);

  for (const side of ['Right', 'Left']) {
    const s = h.palms[side];
    if (!s) continue;
    const key = side[0];
    const p = s.hand.localToWorld(_p.copy(s.pLocal));
    const n = _n.copy(s.nLocal).transformDirection(s.hand.matrixWorld).multiplyScalar(T.SIGN).normalize();
    if (T.UP_ASSIST > 0) n.lerp(UP, T.UP_ASSIST).normalize();

    if (out) {
      (out['palm' + key] ??= new THREE.Vector3()).copy(p);
      (out['norm' + key] ??= new THREE.Vector3()).copy(n);
    }
    const c = (out ? (out['ballOn' + key] ??= new THREE.Vector3()) : new THREE.Vector3()).copy(p).addScaledVector(n, ballR);
    _acc.add(c);
    k++;
  }
  if (!k) return false;
  center.copy(_acc).multiplyScalar(1 / k);
  if (out) (out.palmsBall ??= [0, 0, 0]);
  if (Array.isArray(out?.palmsBall)) {
    out.palmsBall[0] = center.x;
    out.palmsBall[1] = center.y;
    out.palmsBall[2] = center.z;
  }

  if (h.hips && h.neck && h.torsoR > 0) {
    const w = smooth(Math.min(1, age / T.BODY_RAMP));
    if (w > 0) {
      h.hips.getWorldPosition(_a);
      h.neck.getWorldPosition(_b);
      _ab.copy(_b).sub(_a);
      const u = THREE.MathUtils.clamp(_q.copy(center).sub(_a).dot(_ab) / (_ab.lengthSq() || 1e-6), 0, 1);
      _q.copy(_a).addScaledVector(_ab, u);
      const d = center.distanceTo(_q);
      const min = h.torsoR + ballR;
      if (d < min && d > 1e-5) {
        const pushed = _q.clone().add(center.clone().sub(_q).setLength(min));
        center.lerp(pushed, w);
      }
    }
  }
  center.y = Math.max(ballR, center.y);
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
  const lR = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
    new THREE.LineBasicMaterial({ color: 0xffff00, depthTest: false })
  );
  const lL = lR.clone();
  lL.geometry = lR.geometry.clone();
  [pR, pL, cB, lR, lL].forEach((o) => { o.renderOrder = 999; scene.add(o); });

  return (out, center) => {
    if (!out?.palmR) return;
    pR.position.copy(out.palmR);
    pL.position.copy(out.palmL ?? out.palmR);
    cB.position.copy(center);
    const seg = (line, p, n) => {
      const a = line.geometry.attributes.position;
      a.setXYZ(0, p.x, p.y, p.z);
      const e = p.clone().addScaledVector(n, 0.25);
      a.setXYZ(1, e.x, e.y, e.z);
      a.needsUpdate = true;
    };
    seg(lR, out.palmR, out.normR);
    if (out.palmL) seg(lL, out.palmL, out.normL);
  };
}
