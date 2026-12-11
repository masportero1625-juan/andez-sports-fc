// src/throwMath.js
// Matemática PURA del saque con la mano (sin three, sin React): se puede probar en Node.

// ---------------------------------------------------------------------------
// 1) Perfil de rodadura CONTINUO EN VELOCIDAD (HOLD -> FLIGHT sin salto ni pausa)
//    s(0) = 0, s'(0) = v0c (velocidad real de la mano), s(Tf) = D exacto.
//    La velocidad sube linealmente de v0c a la de crucero vc en `ramp` segundos y luego se mantiene.
// ---------------------------------------------------------------------------
export function rollProfile(D, Tf, v0, ramp = 0.08) {
  const T = Math.max(1e-3, Tf);
  const avg = D / T;
  const r = Math.min(ramp, 0.25 * T);
  const v0in = Number.isFinite(v0) ? v0 : avg;
  const v0c = Math.min(1.35 * avg, Math.max(0.85 * avg, v0in));
  const vc = (D - 0.5 * r * v0c) / (T - 0.5 * r);
  const sR = 0.5 * r * (v0c + vc);
  const clampT = (tau) => Math.min(Math.max(tau, 0), T);
  const s = (tau) => {
    const x = clampT(tau);
    return x <= r ? v0c * x + (0.5 * (vc - v0c) * x * x) / r : sR + vc * (x - r);
  };
  const v = (tau) => {
    const x = clampT(tau);
    return x <= r ? v0c + ((vc - v0c) * x) / r : vc;
  };
  return { s, v, v0c, vc, r, T };
}

// ---------------------------------------------------------------------------
// 2) Detección del instante de suelta mirando la TRAYECTORIA REAL del clip
//    S = { t:[s], p:[[x,y,z],...] (punto de la palma, mundo), fwd:[fx,fz] (adelante del personaje) }
//    rule: 'lowest' (péndulo: punto más bajo) | 'peakSpeed' (pico de velocidad de la mano)
// ---------------------------------------------------------------------------
const parabolaVertex = (t, arr, i) => {
  const N = arr.length - 1;
  if (i <= 0 || i >= N) return t[i];
  const y0 = arr[i - 1], y1 = arr[i], y2 = arr[i + 1];
  const den = y0 - 2 * y1 + y2;
  if (Math.abs(den) < 1e-12) return t[i];
  const off = Math.max(-1, Math.min(1, (0.5 * (y0 - y2)) / den));
  return t[i] + off * (t[i + 1] - t[i]);
};

const interpP = (S, tq) => {
  const { t, p } = S;
  const N = t.length - 1;
  const x = Math.min(Math.max(tq, t[0]), t[N]);
  let i = 0;
  while (i < N - 1 && t[i + 1] < x) i++;
  const k = (x - t[i]) / Math.max(1e-9, t[i + 1] - t[i]);
  return [0, 1, 2].map((c) => p[i][c] + (p[i + 1][c] - p[i][c]) * k);
};

export function detectRelease(S, rule = 'lowest', opt = {}) {
  const { t, p } = S;
  const N = t.length - 1;
  if (!t || N < 8) return { ok: false, why: 'muy pocas muestras' };
  const fx = S.fwd?.[0] ?? 0, fz = S.fwd?.[1] ?? 1;
  const f = p.map((q) => q[0] * fx + q[2] * fz);

  // 1) máxima extensión trasera (mínimo de la coordenada hacia adelante) en la primera parte del clip
  const backMax = Math.floor(N * (opt.backFrac ?? 0.7));
  let iBack = 0;
  for (let i = 1; i <= backMax; i++) if (f[i] < f[iBack]) iBack = i;

  // 2) velocidad 3D por diferencias centrales
  const sp = p.map((_, i) => {
    const a = p[Math.max(0, i - 1)], b = p[Math.min(N, i + 1)];
    const dt = t[Math.min(N, i + 1)] - t[Math.max(0, i - 1)] || 1e-6;
    return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / dt;
  });

  // 3) la suelta ocurre DESPUÉS de la máxima extensión trasera
  const winEnd = Math.min(N - 1, iBack + Math.floor(N * (opt.winFrac ?? 0.6)));
  let iRel = Math.min(iBack + 1, winEnd);
  for (let i = iBack + 1; i <= winEnd; i++) {
    if (rule === 'peakSpeed' ? sp[i] > sp[iRel] : p[i][1] < p[iRel][1]) iRel = i;
  }
  const tRel = parabolaVertex(t, rule === 'peakSpeed' ? sp : p.map((q) => q[1]), iRel);

  // 4) velocidad horizontal de la mano en la suelta (m/s)
  const h = Math.min(0.04, (t[N] - t[0]) / 4);
  const a = interpP(S, tRel - h), b = interpP(S, tRel + h);
  const vx = (b[0] - a[0]) / (2 * h), vy = (b[1] - a[1]) / (2 * h), vz = (b[2] - a[2]) / (2 * h);
  const v0 = Math.hypot(vx, vz);
  const vlen = Math.hypot(vx, vy, vz) || 1;

  const ok = tRel > t[iBack] + 0.04 && tRel < t[N] - 0.02 && Number.isFinite(v0);
  return {
    ok, why: ok ? '' : 'suelta fuera de ventana',
    iBack, tBack: t[iBack], iRel, tRel, v0, vhat: [vx / vlen, vy / vlen, vz / vlen],
    yRel: interpP(S, tRel)[1],
  };
}

// ---------------------------------------------------------------------------
// 3) Eje local de la palma, elegido por FÍSICA del clip (no por suposiciones de ejes)
//    cands = [{ local:[x,y,z], dirs:[[x,y,z] por muestra] }]
//    mode 'up'       -> la palma sostiene el balón: su normal apunta hacia ARRIBA durante el péndulo
//    mode 'velocity' -> la palma empuja el balón: su normal apunta hacia donde va la mano al soltar
// ---------------------------------------------------------------------------
export function pickPalmAxis(cands, iFrom, iTo, mode = 'up', vhat = [0, 0, 1]) {
  const lo = Math.max(0, Math.min(iFrom, iTo)), hi = Math.max(iFrom, iTo);
  const scored = cands.map((c) => {
    let sc = 0, n = 0;
    for (let i = lo; i <= hi; i++) {
      const d = c.dirs[i];
      if (!d) continue;
      sc += mode === 'up' ? d[1] : d[0] * vhat[0] + d[1] * vhat[1] + d[2] * vhat[2];
      n++;
    }
    return { local: c.local, score: n ? sc / n : -9 };
  }).sort((a, b) => b.score - a.score);
  const margin = scored.length > 1 ? scored[0].score - scored[1].score : 1;
  return { local: scored[0].local, score: scored[0].score, margin, confident: scored[0].score > 0.25 && margin > 0.08 };
}
