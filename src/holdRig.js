import * as THREE from 'three';

export const HOLD_TUNE = {
  PALM_T: 1.55,     // proyecta el centro del balón hacia los dedos/centro real de las manos
  SKIN: 0.35,       // separa el balón de la superficie interna para que los guantes lo abracen por fuera
  SIGN: -1,         // normal hacia el interior de las palmas
  UP_ASSIST: 0.14,  // acompaña el giro de las palmas hacia arriba al incorporarse
  TORSO_K: 0.14,    // permite que las manos sostengan el balón adelante sin que el pecho lo empuje hacia las muñecas
  BODY_RAMP: 0.50,  // transición suave hacia el pecho al enderezarse
  BLEND: 0.001,     // 0.001 = agarre inmediato sin división por cero (NaN)
  PALM_OFFSET_R: { x: 0.015, y: 0.168, z: 0.012 }, // ajuste fino final: centra el balón en palmas/dedos arriba y abajo
  PALM_OFFSET_L: { x: -0.015, y: 0.168, z: 0.012 }, // espejo mano izquierda
  // --- Saque con una sola mano (rightHand): balón APOYADO en la palma derecha ---
  RIGHT_PALM_T: 0.55,      // centro de palma = 55% del camino muñeca -> nudillo del dedo medio
  RIGHT_SKIN: 0.20,        // medio grosor de la mano (fracción del largo muñeca -> nudillo) hacia la normal
  RIGHT_BALL_R: 0.35,      // radio VISIBLE del balón (sphereGeometry 0.35 en TacticalBall3D)
  RIGHT_UP_ASSIST: 0.25,   // 0..1: la gravedad "endereza" la normal hacia arriba (balón apoyado, no pegado)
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
  let rpalm = null;

  for (const side of ['Right', 'Left']) {
    const hand = findBone(root, side + 'Hand');
    if (!hand) continue;
    const mid = findBone(root, side + 'HandMiddle1') ?? hand.children.find((c) => c.isBone);
    const forearm = findBone(root, side + 'ForeArm');

    const hP = wp(hand);
    let len = 0.08;
    let finger = null;

    if (mid) {
      const mP = wp(mid);
      len = hP.distanceTo(mP);
      finger = mP.clone().sub(hP).normalize();
    } else if (forearm) {
      const fP = wp(forearm);
      len = hP.distanceTo(fP) * 0.35;
      finger = hP.clone().sub(fP).normalize();
    } else {
      continue;
    }

    const n = new THREE.Vector3(0, -1, 0);
    n.addScaledVector(finger, -n.dot(finger)).normalize();
    const inv = hand.matrixWorld.clone().invert();

    const off = side === 'Right' ? T.PALM_OFFSET_R : T.PALM_OFFSET_L;
    let socket = hand.getObjectByName('palmSocket_' + side[0]);
    if (!socket) {
      socket = new THREE.Object3D();
      socket.name = 'palmSocket_' + side[0];
      hand.add(socket);
    }
    socket.position.set(off.x, off.y, off.z);

    palms[side] = { hand, socket, nLocal: n.clone().transformDirection(inv) };

    // Datos de la palma derecha para el saque con una mano (todo en el espacio LOCAL del hueso de la mano)
    if (side === 'Right' && mid && mid.parent === hand) {
      const fl = mid.position.clone();
      const flen = fl.length();
      if (flen > 1e-6) {
        rpalm = {
          hand,
          len: flen,                                         // largo muñeca -> nudillo (unidades locales)
          fingerLocal: fl.clone().normalize(),               // dirección de los dedos (local)
          pCenterLocal: fl.clone().multiplyScalar(T.RIGHT_PALM_T), // centro de palma sin grosor (local)
        };
      }
    }
  }

  const hips = findBone(root, 'Hips');
  const neck = findBone(root, 'Neck') ?? findBone(root, 'Spine2');
  const lA = findBone(root, 'LeftArm');
  const rA = findBone(root, 'RightArm');
  const shoulder = lA && rA ? wp(lA).distanceTo(wp(rA)) : 0;

  return { palms, rpalm, hips, neck, torsoR: T.TORSO_K * shoulder };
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
    const off = side === 'Right' ? T.PALM_OFFSET_R : T.PALM_OFFSET_L;
    if (s.socket) s.socket.position.set(off.x, off.y, off.z);
    const p = s.socket ? s.socket.getWorldPosition(_p) : s.hand.localToWorld(_p.copy(s.pLocal));
    const n = _n.copy(s.nLocal).transformDirection(s.hand.matrixWorld).multiplyScalar(T.SIGN).normalize();
    if (T.UP_ASSIST > 0) n.lerp(UP, T.UP_ASSIST).normalize();

    if (out) {
      (out['palm' + key] ??= new THREE.Vector3()).copy(p);
      (out['norm' + key] ??= new THREE.Vector3()).copy(n);
    }
    const c = (out ? (out['ballOn' + key] ??= new THREE.Vector3()) : new THREE.Vector3()).copy(p);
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
  center.y = Math.max(0.24, center.y);
  return true;
}

// Piso de rodadura que ya usa todo el motor (centro del balón).
export const BALL_FLOOR_Y = 0.24;

const _rp = new THREE.Vector3();
const _rn = new THREE.Vector3();
const _ax = new THREE.Vector3();

// Balón APOYADO sobre la palma derecha abierta (saque con una mano).
//   centro = centroPalma + normalPalma * radio
// axisLocal = eje de la palma en el espacio local de la mano ([x,y,z], medido del clip por releaseProbe)
//             o null -> respaldo: el balón descansa encima de la palma (vertical).
// No usa 'facing' ni la muñeca: la posición sale de la ORIENTACION REAL de la mano en cada frame.
export function solveRightHandHold(h, ballR, axisLocal, out, center) {
  const s = h?.rpalm;
  if (!s) return false;
  const R = 0.22;

  // 1) Punto de apoyo en el centro de los dedos/palma (78% muñeca -> nudillo)
  _rp.copy(s.fingerLocal).multiplyScalar(s.len * 0.78);
  s.hand.localToWorld(_rp);

  // 2) Normal de la palma estabilizada: evita que en el péndulo trasero se meta hacia la muñeca/antebrazo
  if (axisLocal) {
    _ax.set(axisLocal[0], axisLocal[1], axisLocal[2]);
    _rn.copy(_ax).transformDirection(s.hand.matrixWorld).normalize();
    // Si la palma gira hacia arriba/atrás, proyectar suavemente hacia afuera de la palma y ligeramente hacia el suelo
    if (_rn.y < 0.15) {
      _rn.y = 0.15;
      _rn.normalize();
    }
  } else {
    _rn.copy(UP);
  }

  center.copy(_rp).addScaledVector(_rn, R);
  center.y = Math.max(BALL_FLOOR_Y, center.y);

  if (out) {
    (out.palmRT ??= new THREE.Vector3()).copy(_rp);
    (out.normRT ??= new THREE.Vector3()).copy(_rn);
  }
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
