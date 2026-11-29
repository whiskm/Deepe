/*!
 * DeepeMascot — живой маскот «Дипи» для Chromium/Electron.
 * WebGL2: каждая поза — сетка, которую мягко деформирует риг (дыхание, голова,
 * хвост, хохолок, плавники, волосы, моргание, взгляд), переходы между позами —
 * кроссфейд с «пружинкой», эффекты — отдельные спрайты.
 * Без зависимостей. Координаты рига — в пикселях исходного холста 1200×1312
 * (это 2× от логического 600×656 из ТЗ).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DeepeMascot = api.DeepeMascot;
  if (typeof window !== 'undefined') window.DeepeMascot = api.DeepeMascot;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEG = Math.PI / 180;
  const W0 = 1200, H0 = 1312;          // базовый холст рига
  const CELL = 16;                     // шаг сетки деформации, px
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
  const easeOut = t => 1 - Math.pow(1 - t, 3);
  const easeInOut = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const rnd = (a, b) => a + Math.random() * (b - a);

  // ───────────────────────── шум для «живых» микродвижений
  function noise1(x, seed) {
    const s = (n) => { const v = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453; return v - Math.floor(v); };
    const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
    return lerp(s(i), s(i + 1), u) * 2 - 1;
  }

  // ───────────────────────── пружина (полунеявный Эйлер)
  class Spring {
    constructor(v = 0, k = 120, d = 14) { this.x = v; this.v = 0; this.k = k; this.d = d; this.target = v; }
    step(dt) {
      const n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
      for (let i = 0; i < n; i++) { this.v += (this.k * (this.target - this.x) - this.d * this.v) * h; this.x += this.v * h; }
      return this.x;
    }
    kick(v) { this.v += v; }
  }

  // ───────────────────────── маски весов
  function distToSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
    const t = clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1);
    const qx = ax + dx * t, qy = ay + dy * t;
    return [Math.hypot(px - qx, py - qy), t];
  }
  function inPoly(x, y, pts) {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if (((yi > y) !== (yj > y)) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  // mask: {e:[cx,cy,rx,ry], f:0.3} | {p:[[x,y]...], f:px} | {ya:[y0,y1]} (1 выше y0 → 0 ниже y1) | {xr:[x0,x1]}
  function maskW(m, x, y) {
    if (!m) return 1;
    if (Array.isArray(m)) { let w = 1; for (const k of m) w *= maskW(k, x, y); return w; }
    if (m.not) return 1 - maskW(m.not, x, y);
    if (m.any) { let w = 0; for (const k of m.any) w = Math.max(w, maskW(k, x, y)); return w; }
    if (m.e) {
      const [cx, cy, rx, ry] = m.e; const f = m.f ?? 0.35;
      const r = Math.hypot((x - cx) / rx, (y - cy) / ry);
      return 1 - sstep(1 - f, 1, r);
    }
    if (m.p) {
      const f = m.f ?? 24; let d = 1e9;
      for (let i = 0, j = m.p.length - 1; i < m.p.length; j = i++) d = Math.min(d, distToSeg(x, y, m.p[j][0], m.p[j][1], m.p[i][0], m.p[i][1])[0]);
      const sd = inPoly(x, y, m.p) ? d : -d;
      return sstep(-f * 0.5, f * 0.5, sd);
    }
    if (m.ya) return 1 - sstep(m.ya[0], m.ya[1], y);
    if (m.yb) return sstep(m.yb[0], m.yb[1], y);
    if (m.xa) return 1 - sstep(m.xa[0], m.xa[1], x);
    if (m.xb) return sstep(m.xb[0], m.xb[1], x);
    return 1;
  }
  // позвоночник (полилиния): возвращает {d, t} — расстояние и параметр 0..1 по длине
  function spineInfo(sp, x, y) {
    let best = 1e9, bt = 0, acc = 0, total = 0; const lens = [];
    for (let i = 1; i < sp.length; i++) { const l = Math.hypot(sp[i][0] - sp[i - 1][0], sp[i][1] - sp[i - 1][1]); lens.push(l); total += l; }
    for (let i = 1; i < sp.length; i++) {
      const [d, t] = distToSeg(x, y, sp[i - 1][0], sp[i - 1][1], sp[i][0], sp[i][1]);
      if (d < best) { best = d; bt = (acc + t * lens[i - 1]) / total; }
      acc += lens[i - 1];
    }
    return { d: best, t: bt };
  }

  // ───────────────────────── риг одной позы → набор деформеров с весами
  function compileRig(pose, rig) {
    const cols = Math.ceil(pose.w / CELL), rows = Math.ceil(pose.h / CELL);
    const nx = cols + 1, ny = rows + 1, N = nx * ny;
    const X0 = new Float32Array(N), Y0 = new Float32Array(N), UV = new Float32Array(N * 2);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i, u = Math.min(1, (i * CELL) / pose.w), v = Math.min(1, (j * CELL) / pose.h);
      X0[k] = pose.x + u * pose.w; Y0[k] = pose.y + v * pose.h; UV[k * 2] = u; UV[k * 2 + 1] = v;
    }
    const idx = new Uint16Array(cols * rows * 6); let q = 0;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      idx[q++] = a; idx[q++] = b; idx[q++] = c; idx[q++] = b; idx[q++] = d; idx[q++] = c;
    }
    const defs = [];
    // sparse: индексы и веса только там, где вес > 0
    const sparse = (fn) => {
      const ids = [], ws = [], ts = [];
      for (let k = 0; k < N; k++) { const r = fn(X0[k], Y0[k]); const w = Array.isArray(r) ? r[0] : r; if (w > 1e-3) { ids.push(k); ws.push(w); ts.push(Array.isArray(r) ? r[1] : 0); } }
      return { ids: Uint32Array.from(ids), w: Float32Array.from(ws), t: Float32Array.from(ts) };
    };
    const R = rig;
    // 1. моргание
    (R.eyes || []).forEach((e, i) => {
      const [cx, cy, rx, ry] = e;
      const s = sparse((x, y) => maskW({ e: [cx, cy - ry * 0.15, rx * 1.18, ry * 1.55], f: 0.42 }, x, y));
      defs.push({ kind: 'blink', side: i, ylid: cy + ry * 0.62, ...s });
    });
    // 2. доп. деформеры, привязанные к голове
    (R.extras || []).filter(x => x.parent === 'head').forEach(x => defs.push(extraDef(x, sparse)));
    // 3. хохолок
    if (R.ahoge) {
      const a = R.ahoge, rr = a.r || 40;
      const s = sparse((x, y) => { const si = spineInfo(a.spine, x, y); const w = 1 - sstep(rr, rr * 1.9, si.d); return [w * (a.mask ? maskW(a.mask, x, y) : 1), si.t]; });
      defs.push({ kind: 'ahoge', cx: a.spine[0][0], cy: a.spine[0][1], ...s });
    }
    // 4. плавники-уши
    (R.fins || []).forEach((f, i) => {
      const [px, py] = f.pivot, [tx, ty] = f.tip, L2 = (tx - px) ** 2 + (ty - py) ** 2;
      const s = sparse((x, y) => [maskW(f.mask, x, y), clamp(((x - px) * (tx - px) + (y - py) * (ty - py)) / L2, 0, 1)]);
      defs.push({ kind: 'fin', side: i, cx: px, cy: py, dir: Math.sign(tx - px) || 1, ...s });
    });
    // 5. пряди волос
    // (пряди волос и параллакс лица отключены: давали «плывущие» глаза и волосы)
    // 6. лицо (взгляд, параллакс)

    // 7. голова
    const [nX, nY] = R.neck;
    const widen = (m) => Array.isArray(m) ? m.map(widen) : (m && m.ya) ? { ya: [m.ya[0] - 35, m.ya[1] + 45] } : (m && m.any) ? { any: m.any.map(widen) } : m;
    defs.push({ kind: 'head', cx: nX, cy: nY, ...sparse((x, y) => maskW(widen(R.head || { ya: [nY - 40, nY + 70] }), x, y)) });
    // 8. доп. деформеры тела
    (R.extras || []).filter(x => x.parent !== 'head').forEach(x => defs.push(extraDef(x, sparse)));
    // 9. хвост
    if (R.tail) {
      const tl = R.tail, sp = tl.spine, r0 = tl.r[0], r1 = tl.r[1];
      const s = sparse((x, y) => {
        const si = spineInfo(sp, x, y), rr = lerp(r0, r1, si.t);
        let w = 1 - sstep(rr, rr + 26, si.d);
        if (tl.mask) w *= maskW(tl.mask, x, y);
        return [w, si.t];
      });
      smoothT(s, nx, ny, 10);
      defs.push({ kind: 'tail', cx: sp[0][0], cy: sp[0][1], ...s });
    }
    // 9b. ноги при ходьбе: сдвиг нижней части ног (ступня сдвигается целиком, голень наклоняется)
    if (R.legs) defs.push({ kind: 'legs', ...sparse((x, y) => maskW(R.legs.mask, x, y)) });
    // 10. дыхание
    const waist = R.waist, top = R.neck[1];
    const sb = sparse((x, y) => sstep(waist + 40, waist - 70, y));
    sb.w2 = new Float32Array(sb.ids.length);
    const cx0 = R.cx ?? 570;
    for (let n = 0; n < sb.ids.length; n++) { const y = Y0[sb.ids[n]]; sb.w2[n] = sstep(waist + 30, waist - 60, y) * (1 - sstep(top + 20, top - 30, y)); }
    defs.push({ kind: 'breath', waist, top, cx: cx0, ...sb });
    return { N, nx, ny, X0, Y0, UV, idx, defs, X: new Float32Array(N), Y: new Float32Array(N), buf: new Float32Array(N * 4) };
  }
  // сглаживание параметра вдоль хвоста: соседние вершины получают близкие t
  function smoothT(s, nx, ny, iters) {
    const pos = new Map(); s.ids.forEach((k, i) => pos.set(k, i));
    let t = Float32Array.from(s.t);
    for (let it = 0; it < iters; it++) {
      const n2 = new Float32Array(t.length);
      for (let i = 0; i < s.ids.length; i++) {
        const k = s.ids[i]; let sum = t[i] * 2, c = 2;
        for (const kk of [k - 1, k + 1, k - nx, k + nx]) { const j = pos.get(kk); if (j !== undefined) { sum += t[j]; c++; } }
        n2[i] = sum / c;
      }
      t = n2;
    }
    s.t = t;
  }
  function extraDef(x, sparse) {
    const along = x.along; // [[x0,y0],[x1,y1]] — градиент силы
    const s = sparse((px, py) => {
      let w = maskW(x.mask, px, py), t = 1;
      if (along) {
        const [a, b] = along, L2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
        t = clamp(((px - a[0]) * (b[0] - a[0]) + (py - a[1]) * (b[1] - a[1])) / L2, 0, 1);
      }
      return [w, t];
    });
    return { kind: 'extra', name: x.name, type: x.type || 'rotate', cx: x.pivot ? x.pivot[0] : 0, cy: x.pivot ? x.pivot[1] : 0, pw: x.pow ?? 1, k: x.k ?? 1, ...s };
  }

  // применение деформеров к вершинам
  function deform(m, P, opt) {
    const { X0, Y0, X, Y, defs } = m;
    X.set(X0); Y.set(Y0);
    const rot = (d, angOf) => {
      const { ids, w, t, cx, cy } = d;
      for (let n = 0; n < ids.length; n++) {
        const k = ids[n], a = angOf(w[n], t[n]); if (a === 0) continue;
        const c = Math.cos(a), s = Math.sin(a), dx = X[k] - cx, dy = Y[k] - cy;
        X[k] = cx + dx * c - dy * s; Y[k] = cy + dx * s + dy * c;
      }
    };
    const tr = (d, ox, oy) => { const { ids, w } = d; if (!ox && !oy) return; for (let n = 0; n < ids.length; n++) { const k = ids[n]; X[k] += ox * w[n]; Y[k] += oy * w[n]; } };
    for (const d of defs) {
      switch (d.kind) {
        case 'blink': {
          if (opt && opt.noBlink) break;
          const kk = d.side === 0 ? P.blinkL : P.blinkR; if (kk <= 0) break;
          const { ids, w } = d;
          for (let n = 0; n < ids.length; n++) { const k = ids[n]; Y[k] += (d.ylid - Y[k]) * kk * w[n]; }
          break;
        }
        case 'extra': {
          const v = (P.extras[d.name] || 0) * d.k; if (!v && !(d.type === 'txy' && P.extras[d.name + '.y'])) break;
          // поворот: кисть/предплечье двигаются целиком, изгиб — только у основания (локоть, рукав)
          if (d.type === 'rotate') rot(d, (w, t) => v * DEG * w * sstep(0, 0.4, t));
          else if (d.type === 'tx') tr(d, v * 0.5, 0);
          else if (d.type === 'ty') tr(d, 0, v * 0.5);
          else if (d.type === 'txy') { const vv = P.extras[d.name + '.y'] || 0; tr(d, v * 0.5, vv * 0.5); }
          break;
        }
        case 'ahoge': rot(d, (w, t) => P.ahoge * DEG * w * Math.pow(t, 1.3)); break;
        case 'fin': { const a = (d.side === 0 ? P.finL : P.finR) * d.dir; rot(d, (w, t) => -a * DEG * w * sstep(0, 0.35, t)); break; }
        case 'hair': tr(d, d.side === 0 ? P.hairL : P.hairR, 0); break;
        case 'face': tr(d, P.faceX, P.faceY); break;
        case 'head': {
          rot(d, (w) => P.headRot * DEG * w);
          tr(d, P.headX, P.headY);
          break;
        }
        case 'tail': {
          const A = P.tailAmp * DEG, ph = P.tailPhase, lag = P.tailLag, bias = P.tailBias * DEG;
          // основание хвоста у тела неподвижно, плавник — целиком, гнётся только стебель
          rot(d, (w, t) => { const pf = sstep(0.22, 0.95, t); return w * pf * (bias + A * Math.sin(ph - lag * pf)); });
          break;
        }
        case 'legs': tr(d, P.legShear || 0, 0); break;
        case 'breath': {
          const { ids, w, w2, waist, top, cx } = d, b = P.breath, bx = P.breathX;
          const span = waist - top;
          for (let n = 0; n < ids.length; n++) {
            const k = ids[n], y0 = Y0[k];
            const lift = Math.min(Math.max(waist - y0, 0), span) * b * w[n];
            Y[k] -= lift;
            X[k] += (X0[k] - cx) * bx * w2[n];
          }
          break;
        }
      }
    }
  }

  // ───────────────────────── WebGL
  const VS = `#version 300 es
  in vec2 aPos; in vec2 aUV; uniform mat3 uView; uniform mat3 uModel; out vec2 vUV;
  void main(){ vec3 p = uView * uModel * vec3(aPos,1.0); gl_Position = vec4(p.xy,0.0,1.0); vUV = aUV; }`;
  const FS = `#version 300 es
  precision mediump float; in vec2 vUV; uniform sampler2D uTex; uniform float uAlpha; uniform vec3 uTint; out vec4 o;
  void main(){ vec4 c = texture(uTex, vUV); c.rgb *= uTint; o = c * uAlpha; }`;

  function mat3mul(a, b) {
    const r = new Float32Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { let s = 0; for (let k = 0; k < 3; k++) s += a[k * 3 + j] * b[i * 3 + k]; r[i * 3 + j] = s; }
    return r;
  }
  // column-major 2D affine: x' = a x + c y + e ; y' = b x + d y + f
  const aff = (a, b, c, d, e, f) => new Float32Array([a, b, 0, c, d, 0, e, f, 1]);
  const T = (x, y) => aff(1, 0, 0, 1, x, y);
  const S = (sx, sy) => aff(sx, 0, 0, sy, 0, 0);
  const Rz = (a) => aff(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0);
  const about = (m, x, y) => mat3mul(T(x, y), mat3mul(m, T(-x, -y)));

  // ───────────────────────── процедурные текстуры эффектов
  function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  function sparkleTex() {
    const c = makeCanvas(128, 128), g = c.getContext('2d');
    const grd = g.createRadialGradient(64, 64, 0, 64, 64, 60);
    grd.addColorStop(0, 'rgba(255,255,235,0.95)'); grd.addColorStop(0.25, 'rgba(255,226,120,0.55)'); grd.addColorStop(1, 'rgba(255,210,90,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
    g.translate(64, 64); g.fillStyle = '#fff8d8'; g.strokeStyle = '#f4b73b'; g.lineWidth = 3;
    g.beginPath();
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4 - Math.PI / 2, r = i % 2 ? 9 : 46; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
    g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(0, 0, 6, 0, Math.PI * 2); g.fill();
    return c;
  }
  function dotTex() {
    const c = makeCanvas(64, 64), g = c.getContext('2d');
    g.fillStyle = '#3a3f8f'; g.beginPath(); g.arc(32, 32, 22, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.45)'; g.beginPath(); g.arc(25, 25, 7, 0, Math.PI * 2); g.fill();
    return c;
  }
  function shadowTex() {
    const c = makeCanvas(256, 64), g = c.getContext('2d');
    const grd = g.createRadialGradient(128, 32, 0, 128, 32, 128);
    grd.addColorStop(0, 'rgba(20,24,80,0.55)'); grd.addColorStop(0.55, 'rgba(20,24,80,0.22)'); grd.addColorStop(1, 'rgba(20,24,80,0)');
    g.setTransform(1, 0, 0, 0.25, 0, 24); g.fillStyle = grd; g.beginPath(); g.arc(128, 32, 128, 0, Math.PI * 2); g.fill();
    return c;
  }
  function heartTex() {
    const c = makeCanvas(128, 128), g = c.getContext('2d');
    const heart = () => { g.beginPath(); g.moveTo(64, 112); g.bezierCurveTo(10, 78, 4, 40, 30, 24); g.bezierCurveTo(48, 13, 60, 24, 64, 38); g.bezierCurveTo(68, 24, 80, 13, 98, 24); g.bezierCurveTo(124, 40, 118, 78, 64, 112); g.closePath(); };
    const grd = g.createLinearGradient(0, 16, 0, 112); grd.addColorStop(0, '#ff9ac0'); grd.addColorStop(1, '#ff4f8b');
    heart(); g.fillStyle = grd; g.fill(); g.lineWidth = 5; g.strokeStyle = '#c2185b'; g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.75)'; g.beginPath(); g.ellipse(38, 40, 9, 6, -0.6, 0, Math.PI * 2); g.fill();
    return c;
  }
  function tearTex() {
    const c = makeCanvas(64, 96), g = c.getContext('2d');
    g.beginPath(); g.moveTo(32, 6); g.bezierCurveTo(40, 30, 56, 46, 56, 64); g.arc(32, 64, 24, 0, Math.PI); g.bezierCurveTo(8, 46, 24, 30, 32, 6); g.closePath();
    const grd = g.createLinearGradient(0, 6, 0, 88); grd.addColorStop(0, '#d8f1ff'); grd.addColorStop(1, '#6ec3ff');
    g.fillStyle = grd; g.fill(); g.lineWidth = 4; g.strokeStyle = '#3a7fd0'; g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.85)'; g.beginPath(); g.ellipse(24, 62, 5, 9, 0.3, 0, Math.PI * 2); g.fill();
    return c;
  }
  function angerTex() {
    // «💢»: четыре изогнутые скобки
    const c = makeCanvas(128, 128), g = c.getContext('2d');
    g.translate(64, 64); g.lineCap = 'round'; g.lineJoin = 'round';
    for (let i = 0; i < 4; i++) {
      g.save(); g.rotate(i * Math.PI / 2 + Math.PI / 4);
      g.beginPath(); g.moveTo(-16, -44); g.quadraticCurveTo(-12, -14, -44, -16);
      g.strokeStyle = '#8f1020'; g.lineWidth = 17; g.stroke();
      g.strokeStyle = '#ff3b4f'; g.lineWidth = 10; g.stroke();
      g.restore();
    }
    return c;
  }
  function questionTex() {
    const c = makeCanvas(112, 150), g = c.getContext('2d');
    g.font = 'bold 132px "Segoe UI", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineJoin = 'round'; g.lineWidth = 14; g.strokeStyle = '#ffffff'; g.strokeText('?', 56, 80);
    g.fillStyle = '#3a3f8f'; g.fillText('?', 56, 80);
    return c;
  }
  function arcTex() {
    const c = makeCanvas(128, 128), g = c.getContext('2d');
    g.lineCap = 'round'; g.strokeStyle = '#2b2f7a'; g.lineWidth = 9;
    g.beginPath(); g.arc(20, 64, 70, -0.55, 0.55); g.stroke();
    g.lineWidth = 7; g.beginPath(); g.arc(4, 64, 100, -0.36, 0.36); g.stroke();
    return c;
  }

  // ───────────────────────── описание состояний
  // loop: зацикленное «фоновое» состояние; иначе реакция на duration мс и возврат.
  const STATES = {
    idle:        { pose: 'idle', loop: true },
    // позы attentive нет (убрана в приложении Deepe): состояние оставлено для совместимости и показывает idle
    attentive:   { pose: 'idle', loop: true },
    blink:       { pose: null, dur: 260 },
    'look-left': { pose: 'look-left', dur: 1500 },
    'look-right':{ pose: 'look-right', dur: 1500 },
    'ear-twitch':{ pose: 'ear-twitch', dur: 700 },
    'tail-up':   { pose: 'tail-up', loop: true },
    'tail-low':  { pose: 'tail-low', loop: true },
    happy:       { pose: 'happy', dur: 1600 },
    laugh:       { pose: 'happy', dur: 1900 },
    celebrate:   { pose: 'celebrate', dur: 2300 },
    surprised:   { pose: 'surprised', dur: 1500 },
    thinking:    { pose: 'thinking', loop: true },
    sad:         { pose: 'sad', dur: 2600 },
    error:       { pose: 'sad', dur: 2200 },
    permission:  { pose: 'permission', loop: true },
    sleep:       { pose: 'sleep', loop: true },
    waking:      { pose: 'waking', dur: 2000, next: 'idle' },
    yawn:        { pose: 'yawn', dur: 1900 },
    dragged:     { pose: 'dragged', loop: true },
    listening:   { pose: 'listening', loop: true },
    wave:        { pose: 'wave', dur: 2400 },
    greet:       { pose: 'greet', dur: 2200 },
    read:        { pose: 'read', loop: true },
    type:        { pose: 'type', loop: true },
    search:      { pose: 'search', loop: true },
    'look-screen': { pose: 'look-screen', loop: true },
    pilot:       { pose: 'pilot', loop: true },
    'tab-pressed': { pose: 'tab-pressed', dur: 1700 },
    relieved:    { pose: 'relieved', dur: 2400 },
    'low-limit': { pose: 'low-limit', loop: true },
    // эмоции без отдельного арта: готовая поза + движение + процедурные эффекты
    cry:         { pose: 'sad', dur: 3800 },
    scared:      { pose: 'tab-pressed', dur: 2400 },
    angry:       { pose: 'sad', dur: 2800 },
    confused:    { pose: 'thinking', dur: 2600 },
    love:        { pose: 'happy', dur: 2600 },
    // ходьба: цикл из 8 кадров (rig.walk), фоновая — идёт, пока не сменишь состояние
    'walk-right': { pose: 'walk-r1', loop: true, walk2: 'right' },
    'walk-left':  { pose: 'walk-l1', loop: true, walk2: 'left' },
    // бег (приложение Deepe): те же кадры, цикл в RUN_RATE раз чаще, корпус наклонён вперёд.
    // 'walk' и 'run' без стороны — в ту сторону, куда смотрит face().
    'run-right':  { pose: 'walk-r1', loop: true, walk2: 'right', run: true },
    'run-left':   { pose: 'walk-l1', loop: true, walk2: 'left', run: true },
  };
  /** Во сколько раз бег быстрее ходьбы (и цикл кадров, и walkVelocity()). */
  const RUN_RATE = 1.75;
  /** Наибольший наклон на весу при перетаскивании, градусы: иначе от сильного рывка Дипи вылетала за окно. */
  const DRAG_MAX_ROT = 18;

  // в спокойном режиме (низкая интенсивность эмоций) не показываем эмоциональные эффекты
  const CALM_SKIP = { sparkles: true, sweat: true, hearts: true, tears: true };

  // базовые параметры «характера» движения для каждого состояния
  const STYLE = {
    'walk-right': { br: 0, brT: 3, sway: 0, head: 0, tail: 5, tailT: 1, fin: 0 },
    'walk-left':  { br: 0, brT: 3, sway: 0, head: 0, tail: 5, tailT: 1, fin: 0 },
    'run-right':  { br: 0, brT: 2, sway: 0, head: 0, tail: 7, tailT: 0.6, fin: 0 },
    'run-left':   { br: 0, brT: 2, sway: 0, head: 0, tail: 7, tailT: 0.6, fin: 0 },
    _:          { br: 0.016, brT: 3.8, sway: 0.35, head: 0.9, tail: 5, tailT: 2.7, tailBias: 0, fin: 0, blink: true },
    sleep:      { br: 0.028, brT: 5.6, sway: 0.15, head: 0.4, tail: 3, tailT: 5.2, tailBias: -2, fin: -5, blink: false },
    sad:        { br: 0.012, brT: 4.6, sway: 0.2, head: 0.5, tail: 2.5, tailT: 4.2, tailBias: -5, fin: -7 },
    error:      { br: 0.012, brT: 4.6, sway: 0.2, head: 0.5, tail: 2.5, tailT: 4.2, tailBias: -5, fin: -7 },
    'low-limit':{ br: 0.012, brT: 4.8, sway: 0.2, head: 0.5, tail: 2.5, tailT: 4.4, tailBias: -5, fin: -6 },
    happy:      { br: 0.02, brT: 2.6, sway: 0.5, head: 1.2, tail: 11, tailT: 0.9, fin: 4 },
    laugh:      { br: 0.02, brT: 2.4, sway: 0.4, head: 1.2, tail: 12, tailT: 0.8, fin: 5 },
    celebrate:  { br: 0.02, brT: 2.4, sway: 0.4, head: 1.2, tail: 13, tailT: 0.75, fin: 6 },
    greet:      { br: 0.018, brT: 3, sway: 0.4, head: 1, tail: 9, tailT: 1.1, fin: 3 },
    wave:       { br: 0.018, brT: 3, sway: 0.4, head: 1, tail: 9, tailT: 1.1, fin: 3 },
    surprised:  { br: 0.014, brT: 2.2, sway: 0.2, head: 0.6, tail: 6, tailT: 1.4, fin: 7, blink: false },
    'tab-pressed': { br: 0.014, brT: 1.6, sway: 0.2, head: 0.5, tail: 4, tailT: 0.9, fin: -4, blink: false },
    thinking:   { br: 0.014, brT: 4.2, sway: 0.3, head: 0.5, tail: 4, tailT: 3.4 },
    type:       { br: 0.012, brT: 3.6, sway: 0.15, head: 0.4, tail: 4, tailT: 2.4 },
    read:       { br: 0.013, brT: 4, sway: 0.2, head: 0.3, tail: 4, tailT: 3 },
    search:     { br: 0.013, brT: 3.6, sway: 0.2, head: 0.4, tail: 5, tailT: 2.4 },
    pilot:      { br: 0.013, brT: 3.2, sway: 0.15, head: 0.3, tail: 4, tailT: 2.2, fin: 2 },
    'look-screen': { br: 0.012, brT: 3.6, sway: 0.15, head: 0.3, tail: 4, tailT: 2.6 },
    dragged:    { br: 0.01, brT: 2.8, sway: 0, head: 0.4, tail: 6, tailT: 1.6, fin: 3, blink: true },
    relieved:   { br: 0.02, brT: 4.4, sway: 0.3, head: 0.6, tail: 4, tailT: 3.2 },
    yawn:       { br: 0.012, brT: 4, sway: 0.2, head: 0.5, tail: 3, tailT: 3.6, blink: false },
    waking:     { br: 0.01, brT: 4, sway: 0.1, head: 0.3, tail: 4, tailT: 2.6, blink: false },
    cry:        { br: 0.02, brT: 1.3, sway: 0.15, head: 0.4, tail: 2, tailT: 4.6, tailBias: -6, fin: -9 },
    scared:     { br: 0.016, brT: 1.1, sway: 0.1, head: 0.4, tail: 3, tailT: 0.7, tailBias: -4, fin: -8, blink: false },
    angry:      { br: 0.02, brT: 1.6, sway: 0.2, head: 0.5, tail: 10, tailT: 0.55, fin: -3 },
    confused:   { br: 0.014, brT: 4, sway: 0.3, head: 0.5, tail: 4, tailT: 3 },
    love:       { br: 0.02, brT: 2.8, sway: 0.45, head: 1.1, tail: 9, tailT: 1.1, fin: 4 },
    blink:      {},
  };

  class DeepeMascot {
    /**
     * @param {HTMLElement} el — контейнер (канвас займёт его целиком)
     * @param {object} [o]
     *   base: путь к папке с ассетами ('./deepe/')
     *   rig: объект рига или путь к rig.json
     *   padding: поля вокруг коробки 600×656 для эффектов, в логических px [top,right,bottom,left]
     *   lookAtPointer: глаза следят за курсором (true)
     *   autoIdle: сама моргает, оглядывается, шевелит ушами (true)
     *   initialState: фоновая поза первого кадра (по умолчанию idle)
     *   onState: (name) => {} — колбэк смены состояния
     */
    constructor(el, o = {}) {
      this.el = el; this.o = Object.assign({ base: './deepe/', rig: 'rig.json', padding: [48, 70, 8, 70], lookAtPointer: true, autoIdle: true, maxTextures: 30, dpr: 0 }, o);
      this.canvas = document.createElement('canvas');
      Object.assign(this.canvas.style, { width: '100%', height: '100%', display: 'block' });
      el.appendChild(this.canvas);
      const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: true, preserveDrawingBuffer: !!o.preserveDrawingBuffer });
      if (!gl) throw new Error('DeepeMascot: нужен WebGL2');
      this.gl = gl;
      this._initGL();
      this.tex = new Map(); this.meshes = new Map(); this.loading = new Map();
      this.layers = []; this.fx = []; this.tw = [];
      this.time = 0; this.stateT = 0;
      this.state = STATES[o.initialState]?.loop && !STATES[o.initialState].walk2 ? o.initialState : 'idle';
      this.persist = this.state; this.stateDef = STATES[this.state];
      /** Куда смотрит при ходьбе (-1 влево, 1 вправо) и множитель скорости шага (Настройки → Прогулки). */
      this.facing = 1; this.walkRate = 1;
      /** Увеличение от земли (1 — обычный размер): под курсором приложение ставит 1.06. Рисуется в риге, поэтому без мыла. */
      this.zoom = 1;
      this.sp = {
        sx: new Spring(1, 260, 15), sy: new Spring(1, 260, 15), y: new Spring(0, 170, 16), rot: new Spring(0, 40, 4.2),
        look: new Spring(0, 60, 13), lookY: new Spring(0, 60, 13), ahoge: new Spring(0, 90, 5.5), finL: new Spring(0, 160, 9), finR: new Spring(0, 160, 9),
        hairL: new Spring(0, 70, 6), hairR: new Spring(0, 70, 6), headRot: new Spring(0, 50, 11),
        hcx: new Spring(0, 260, 27), hcy: new Spring(0, 260, 27), fcx: new Spring(0, 200, 26), fcy: new Spring(0, 200, 26),
        zoom: new Spring(1, 170, 26),
      };
      this.blinkAt = 1.2; this.blinkT = -1; this.doubleBlink = false;
      this.nextIdleAct = 3.5; this.lookTarget = null; this.pointer = null;
      this.P = { extras: {} }; this._events = {};
      this._raf = 0; this._last = 0; this.manual = !!o.manual; this.speed = 1;
      this._resize = this._resize.bind(this); this._frame = this._frame.bind(this);
      if (typeof ResizeObserver !== 'undefined') { this._ro = new ResizeObserver(this._resize); this._ro.observe(el); }
      this._resize();
      if (this.o.lookAtPointer) {
        this._onMove = (e) => { this.pointer = { x: e.clientX, y: e.clientY, t: this.time }; };
        window.addEventListener('pointermove', this._onMove, { passive: true });
      }
      this.ready = this._load();
    }

    // ───────── публичный API
    /** Переключить состояние. Фоновые (loop) запоминаются, реакции проигрываются и возвращают в фоновое. */
    play(name, opts = {}) {
      if (name === 'walk' || name === 'run') name = `${name}-${this.facing < 0 ? 'left' : 'right'}`;
      const def = STATES[name]; if (!def) { console.warn('DeepeMascot: нет состояния', name); return this; }
      if (name === 'blink') { this.blink(); return this; }
      // во время ходьбы: сначала доделать шаг и развернуться, потом выполнить команду
      const wk = this._wk;
      if (wk && !opts._wk) {
        if (def.walk2 === wk.name) {
          wk.next = null;
          // ходьба ↔ бег в ту же сторону: шаг продолжается, меняется только темп
          if (this.state !== name) { this.state = name; this.stateDef = def; this.persist = name; }
          return this;
        }
        wk.next = { name, opts };
        if (wk.mode === 'in') { wk.mode = 'out'; wk.t = 0; }
        return this;
      }
      if (def.loop) this.persist = name;
      this.state = name; this.stateDef = def; this.stateT = 0; this.stateDur = opts.duration ?? def.dur ?? 0;
      this._events = {};
      if (def.walk2) this.facing = def.walk2 === 'left' ? -1 : 1;
      if (def.walk2 && this.rig && this.rig.walk) this._wkStart(def.walk2);
      else if (def.pose) this._toPose(def.pose, 'auto');
      this._onEnter(name);
      if (this.o.onState) this.o.onState(name);
      return this;
    }
    /** Синоним play() для фоновых состояний */
    set(name) { return this.play(name); }
    /** Моргнуть сейчас */
    blink(double = false) { this.blinkT = 0; this.doubleBlink = double; return this; }
    /** Эффект поверх: 'zzz' | 'exclamation' | 'sweat' | 'thought' | 'sparkles' | 'motion' | 'hearts' | 'tears' | 'anger' | 'question' */
    effect(name, opt = {}) { if (this.o.calm && CALM_SKIP[name]) return this; this._spawnFx(name, opt); return this; }
    /** Смотреть в точку экрана (clientX/Y). null — вернуть взгляд. */
    lookAt(x, y) { this.lookTarget = x == null ? null : { x, y }; return this; }
    /** Перетаскивание (для desktop-pet): начать/двигать/отпустить */
    /** Остановить ходьбу сразу, без доигрывания шага */
    stopWalk() { this._wk = null; return this; }
    dragStart() { this._wk = null; return this._dragStart(); }
    _dragStart() { this._drag = { vx: 0, last: null }; this.play('dragged'); return this; }
    dragMove(dx) { if (!this._drag) return this; this._drag.vx = lerp(this._drag.vx, dx, 0.5); this.sp.rot.kick(-dx * 0.9); return this; }
    dragEnd() { if (!this._drag) return this; this._drag = null; this.persist = 'idle'; this.play('surprised'); this._land(1.0); return this; }
    pause() { cancelAnimationFrame(this._raf); this._raf = 0; return this; }
    resume() { if (!this._raf && !this.manual) { this._last = performance.now(); this._raf = requestAnimationFrame(this._frame); } return this; }
    destroy() {
      this.pause(); this._ro && this._ro.disconnect();
      this._onMove && window.removeEventListener('pointermove', this._onMove);
      { const seen = new Set(); for (const t of this.tex.values()) if (!seen.has(t.t)) { seen.add(t.t); this.gl.deleteTexture(t.t); } }
      this.canvas.remove();
    }
    /** Ручной шаг (для тестов/рендера видео) */
    advance(ms) { this._step(ms / 1000); this._render(); }
    get states() { return Object.keys(STATES); }
    /** Повернуться при ходьбе: -1 влево, 1 вправо. На ходу Дипи разворачивается через 3/4 → анфас → 3/4. */
    face(dir) {
      this.facing = dir < 0 ? -1 : 1;
      const d = this.stateDef;
      if (d && d.walk2 && d.walk2 !== (this.facing < 0 ? 'left' : 'right')) this.play(d.run ? 'run' : 'walk');
      return this;
    }
    _walkRate() { return Math.max(0.25, this.walkRate || 1) * (this.stateDef && this.stateDef.run ? RUN_RATE : 1); }
    /** Скорость ходьбы в CSS-пикселях в секунду (со знаком: + вправо, − влево), 0 — стоит.
     *  Двигай контейнер/окно на walkVelocity() * dt каждый кадр (удобно в onTick), и ноги не будут скользить. */
    walkVelocity() {
      const wk = this._wk;
      if (!wk || wk.mode !== 'walk' || !this.viewport) return 0;
      const C = wk.C, v = C.stride / (C.ms.reduce((a, b) => a + b, 0) / 1000);
      const cssPerRig = this.viewport.s / (this.canvas.width / Math.max(1, this.canvas.getBoundingClientRect().width || this.canvas.width));
      return C.dir * v * cssPerRig * (this.speed || 1) * this._walkRate();
    }

    // ───────── загрузка
    async _load() {
      const o = this.o;
      this.rig = typeof o.rig === 'string' ? await (await fetch(o.base + o.rig)).json() : o.rig;
      this.procTex = { sparkle: this._texFrom(sparkleTex()), dot: this._texFrom(dotTex()), arc: this._texFrom(arcTex()), shadow: this._texFrom(shadowTex()),
        heart: this._texFrom(heartTex()), tear: this._texFrom(tearTex()), anger: this._texFrom(angerTex()), question: this._texFrom(questionTex()) };
      const initialPose = this.stateDef.pose;
      const pre = new Set([initialPose, 'idle', '@blink-eyes', 'look-left', 'look-right', 'ear-twitch', 'happy']);
      await Promise.all(Array.from(pre, p => this._ensure(p)));
      await Promise.all(Object.keys(this.rig.effects).map(k => this._ensureFx(k)));
      this.layers = [{ pose: initialPose, a: 1 }];
      this._onEnter(this.state);
      if (!this.manual) this.resume();
      this._render();
      // фоном подгружаем остальное
      setTimeout(() => { Object.values(this.rig.poses).forEach((p, i) => setTimeout(() => { fetch(this.o.base + p.src).catch(() => {}); }, 80 * i)); }, 400);
      return this;
    }
    _texFrom(src) {
      const gl = this.gl, t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const ext = gl.getExtension('EXT_texture_filter_anisotropic');
      if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 4);
      return { t, w: src.width, h: src.height, used: this.time };
    }
    _img(url) { return new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => (i.decode ? i.decode().then(() => res(i), () => res(i)) : res(i)); i.onerror = rej; i.src = url; }); }
    _ensure(name) {
      if (this.tex.has(name)) { this.tex.get(name).used = this.time; return Promise.resolve(); }
      if (this.loading.has(name)) return this.loading.get(name);
      const meta = this.rig.poses[name]; if (!meta) return Promise.reject(new Error('нет позы ' + name));
      const shared = this._srcTex && this._srcTex.get(meta.src);
      const p = (shared ? Promise.resolve(null) : this._img(this.o.base + meta.src)).then(img => {
        let tx;
        if (shared && shared.refs > 0) { tx = shared.tex; shared.refs++; }
        else { tx = this._texFrom(img || shared.img); (this._srcTex || (this._srcTex = new Map())).set(meta.src, { tex: tx, refs: 1, img }); }
        this.tex.set(name, Object.assign({}, tx, { src: meta.src, used: this.time })); this.loading.delete(name);
        if (!name.startsWith('@')) {
          const mm = this._mesh(name); this.meshes.set(name, mm);
          if (mm.patchName) this._ensure(mm.patchName).catch(() => {});
        }
        this._evict();
      });
      this.loading.set(name, p); return p;
    }
    _ensureFx(name) {
      const meta = this.rig.effects[name];
      return this._img(this.o.base + meta.src).then(img => { this.tex.set('fx:' + name, this._texFrom(img)); });
    }
    _evict() {
      const keep = new Set(['idle', '@blink-eyes', this.stateDef && this.stateDef.pose, this._pending, this._lastGood].filter(Boolean));
      if (this._wk) { const C = this._wk.C; [...C.frames, C.turn, 'idle'].forEach(f => { keep.add(f); const bm = this.meshes.get(f); if (bm && bm.patchName) keep.add(bm.patchName); }); }
      for (const l of this.layers) { keep.add(l.pose); const mm = this.meshes.get(l.pose); if (mm && mm.patchName) keep.add(mm.patchName); }
      const poses = [...this.tex.entries()].filter(([k]) => !k.startsWith('fx:') && !keep.has(k));
      if (poses.length + keep.size <= this.o.maxTextures) return;
      poses.sort((a, b) => a[1].used - b[1].used);
      while (poses.length + keep.size > this.o.maxTextures) {
        const [k, v] = poses.shift(); this.tex.delete(k);
        const sh = v.src && this._srcTex && this._srcTex.get(v.src);
        if (sh) { if (--sh.refs <= 0) { this.gl.deleteTexture(v.t); this._srcTex.delete(v.src); } } else this.gl.deleteTexture(v.t);
        const m = this.meshes.get(k); if (m) { this.gl.deleteBuffer(m.vbo); this.gl.deleteBuffer(m.ibo); this.gl.deleteVertexArray(m.vao); this.meshes.delete(k); }
      }
    }
    _mesh(name) {
      const meta = this.rig.poses[name], rig = this.rig.rigs[meta.rig || name] || this.rig.rigs.idle;
      const m = compileRig(meta, rig); m.rig = rig; m.meta = meta;
      const gl = this.gl;
      m.vao = gl.createVertexArray(); gl.bindVertexArray(m.vao);
      m.vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo); gl.bufferData(gl.ARRAY_BUFFER, m.buf.byteLength, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(this.loc.aPos); gl.vertexAttribPointer(this.loc.aPos, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(this.loc.aUV); gl.vertexAttribPointer(this.loc.aUV, 2, gl.FLOAT, false, 16, 8);
      m.ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.idx, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      // патч закрытых глаз — отдельная маленькая сетка, которая едет вместе с лицом
      const pn = typeof rig.blinkPatch === 'string' ? rig.blinkPatch : (rig.blinkPatch ? '@blink-eyes' : null);
      if (pn && this.rig.poses[pn]) {
        const pm = this.rig.poses[pn];
        const pmesh = compileRig(pm, rig); pmesh.defs = pmesh.defs.filter(d => d.kind !== 'blink');
        pmesh.vao = gl.createVertexArray(); gl.bindVertexArray(pmesh.vao);
        pmesh.vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pmesh.vbo); gl.bufferData(gl.ARRAY_BUFFER, pmesh.buf.byteLength, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(this.loc.aPos); gl.vertexAttribPointer(this.loc.aPos, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(this.loc.aUV); gl.vertexAttribPointer(this.loc.aUV, 2, gl.FLOAT, false, 16, 8);
        pmesh.ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pmesh.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, pmesh.idx, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        m.patch = pmesh; m.patchName = pn;
      }
      return m;
    }

    // ───────── GL
    _initGL() {
      const gl = this.gl;
      const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
      const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      this.prog = p;
      this.loc = { aPos: gl.getAttribLocation(p, 'aPos'), aUV: gl.getAttribLocation(p, 'aUV'), uView: gl.getUniformLocation(p, 'uView'), uModel: gl.getUniformLocation(p, 'uModel'), uTex: gl.getUniformLocation(p, 'uTex'), uAlpha: gl.getUniformLocation(p, 'uAlpha'), uTint: gl.getUniformLocation(p, 'uTint') };
      // квад для эффектов
      this.quad = { vao: gl.createVertexArray(), vbo: gl.createBuffer() };
      gl.bindVertexArray(this.quad.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.quad.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-.5, -.5, 0, 0, .5, -.5, 1, 0, -.5, .5, 0, 1, .5, .5, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(this.loc.aPos); gl.vertexAttribPointer(this.loc.aPos, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(this.loc.aUV); gl.vertexAttribPointer(this.loc.aUV, 2, gl.FLOAT, false, 16, 8);
      gl.bindVertexArray(null);
      this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.pause(); });
    }
    _resize() {
      const r = this.el.getBoundingClientRect(), dpr = this.o.dpr || window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
      // логическая область в координатах рига (2× от 600×656 + поля)
      const [pt, pr, pb, pl] = this.o.padding.map(v => v * 2);
      const vw = W0 + pl + pr, vh = H0 + pt + pb;
      const s = Math.min(w / vw, h / vh); // вписываем с сохранением пропорций
      const ox = (w - vw * s) / 2, oy = (h - vh * s) / 2;
      this.viewport = { s, ox: ox + pl * s, oy: oy + pt * s, w, h };
      // base → clip
      const sx = 2 * s / w, sy = -2 * s / h;
      this.uView = aff(sx, 0, 0, sy, (this.viewport.ox) * 2 / w - 1, 1 - this.viewport.oy * 2 / h);
      if (this.manual) this._render();
    }
    _clientToBase(x, y) {
      const r = this.canvas.getBoundingClientRect(), dpr = this.canvas.width / Math.max(1, r.width);
      const px = (x - r.left) * dpr, py = (y - r.top) * dpr, v = this.viewport;
      return [(px - v.ox) / v.s, (py - v.oy) / v.s];
    }

    // ───────── смена поз
    _toPose(pose, mode) {
      const cur = this.layers[this.layers.length - 1];
      if (cur && cur.pose === pose && this.layers.length === 1) { this._cancelTrans(); return; }
      const go = () => {
        this._cancelTrans();
        const from = this.layers[this.layers.length - 1]?.pose;
        if (!from || from === pose) { this.layers = [{ pose, a: 1 }]; return; }
        const pf = this.rig.poses[from], pt = this.rig.poses[pose];
        const sameBody = pf && pt && (pf.body || from) === (pt.body || pose);
        if (sameBody) {
          const a0 = (this.rig.rigs[from] || {}).headShift || [0, 0], b0 = (this.rig.rigs[pose] || {}).headShift || [0, 0];
          if (Math.hypot(a0[0] - b0[0], a0[1] - b0[1]) > 8) { this._headTurn(from, pose, a0, b0); return; }
        }
        if (sameBody || mode === 'cut') {
          // одно тело, другое лицо: глаза переключаются мгновенно (как настоящий взгляд),
          // а голова плавно доезжает до своего места в новой позе — без «двойных глаз».
          const a = (this.rig.rigs[from] || {}).headShift || [0, 0], b = (this.rig.rigs[pose] || {}).headShift || [0, 0];
          const dx = a[0] - b[0], dy = a[1] - b[1];
          // голову не «доводим» деформацией: это тянуло шею, рот и концы волос
          this.sp.ahoge.kick(-dx * 5);
          this.layers = [{ pose, a: 1 }];
          return;
        }
        // разные тела: «сжатие» → в нижней точке мгновенная смена позы (без растворения,
        // чтобы не было двойных глаз) → голова доезжает до места, тело распрямляется с отскоком.
        const a = (this.rig.rigs[from] || {}).headShift || [0, 0], b = (this.rig.rigs[pose] || {}).headShift || [0, 0];
        const dx = clamp((a[0] - b[0]) * 0.7, -20, 20), dy = clamp((a[1] - b[1]) * 0.7, -20, 20);
        this.sp.sy.kick(-1.7); this.sp.sx.kick(1.15); this.sp.ahoge.kick(-90);
        this._pending = pose;
        this._tween(0.07, () => {}, () => {
          this._pending = null;
          this.layers = [{ pose, a: 1 }];
          this.sp.ahoge.kick(-dx * 4);
        }, 'trans');
      };
      if (this.tex.has(pose) && this.meshes.has(pose)) go();
      else this._ensure(pose).then(() => { if (this.stateDef.pose === pose || this.layers.length === 0) go(); });
    }
    // Плавный поворот головы (look-left/right и обратно).
    // В этих позах лицо нарисовано в развороте: волосы сдвинуты на ~25 px, глаза — на 50–60 px.
    // Чтобы не было ни рывка, ни двойных глаз, смена позы прячется за морганием:
    //   туда:   моргает в исходной позе, голова начинает поворот → открывает глаза уже в новой позе;
    //   обратно: сразу закрывает глаза (в позе с рисунком закрытых глаз) → голова возвращается → открывает.
    // Волосы и лицо (глаза, рот) каждой позы совмещены и плавно доезжают на место (ease-in-out).
    _headTurn(from, pose, a, b) {
      const DUR = 0.56;
      const R = (n) => this.rig.rigs[n] || {};
      const hs = (n) => R(n).headShift || [0, 0], es = (n) => R(n).eyeShift || hs(n);
      const ea = es(from), eb = es(pose);
      const hasP = (n) => !!R(n).blinkPatch && this.meshes.has(n);
      // какую позу показывать в момент u: закрытые глаза берём у той, где они нарисованы
      let seg;
      if (hasP(pose)) seg = [[0, pose, 0.42]];                       // сразу закрыть (в новой позе), открыть на 0.42
      else if (hasP(from)) seg = [[0, from, -1], [0.34, pose, 0]];   // моргнуть в старой, открыть уже в новой
      else seg = [[0, 'idle', -1], [0.4, pose, 0]];                  // «вправо → влево»: через закрытые глаза idle
      if (!this.meshes.has('idle')) seg = seg.filter(x => x[1] !== 'idle');
      const L = { pose: seg[0][1], a: 1, hx: 0, hy: 0, fx: 0, fy: 0 };
      this.layers = [L];
      this._pending = pose;
      this.blinkT = -1; this.blinkAt = Math.max(this.blinkAt, 1.4);
      const dir = Math.sign(b[0] - a[0]) || 1;
      this.sp.ahoge.kick(-(b[0] - a[0]) * 3); this.sp.hairL.kick(-(b[0] - a[0]) * 1); this.sp.hairR.kick(-(b[0] - a[0]) * 1);
      this._tween(DUR, (u) => {
        const e = easeInOut(u);
        const Hx = a[0] + (b[0] - a[0]) * e, Hy = a[1] + (b[1] - a[1]) * e;
        const Ex = ea[0] + (eb[0] - ea[0]) * e, Ey = ea[1] + (eb[1] - ea[1]) * e;
        let cur = seg[0]; for (const sg of seg) if (u >= sg[0]) cur = sg;
        const sp_ = cur[1], h0 = hs(sp_), e0 = es(sp_);
        L.pose = sp_;
        L.hx = Hx - h0[0]; L.hy = Hy - h0[1];
        L.fx = (Ex - e0[0]) - L.hx; L.fy = (Ey - e0[1]) - L.hy;
        // закрытые глаза: -1 — весь сегмент закрыты; t>0 — закрыты до t, потом быстро открываются
        const cl = cur[2];
        this._forceClosed = cl < 0 ? 1 : cl > 0 ? (u < cl ? 1 : 1 - easeInOut(clamp((u - cl) / 0.07, 0, 1))) : 0;
        this._turnRot = dir * 1.3 * Math.sin(Math.PI * u);
      }, () => { this.layers = [{ pose, a: 1 }]; this._forceClosed = 0; this._turnRot = 0; this._pending = null; }, 'trans');
    }
    // прервать незавершённый переход: оставить ту позу, что уже преобладает
    _cancelTrans() {
      this.tw = this.tw.filter(w => w.tag !== 'trans'); this._pending = null; this._forceClosed = 0; this._turnRot = 0;
      if (this.layers.length === 1 && (this.layers[0].hx || this.layers[0].fx)) this.layers = [{ pose: this.layers[0].pose, a: 1 }];
      if (this.layers.length > 1) { const top = this.layers.reduce((p, c) => (c.a >= p.a ? c : p)); this.layers = [{ pose: top.pose, a: 1 }]; }
    }
    _tween(dur, fn, done, tag) { this.tw.push({ t: 0, dur, fn, done, tag }); }

    // ───────── эффекты
    _anchor(kind) {
      const top = this.layers[this.layers.length - 1]; const rig = top && this.rig.rigs[this.rig.poses[top.pose]?.rig || top.pose] || this.rig.rigs.idle;
      const fx = Object.assign({}, this.rig.rigs.idle.fx, rig.fx || {});
      return fx[kind] || fx.head;
    }
    _spawnFx(name, o = {}) {
      const t = this.time;
      const push = (p) => this.fx.push(Object.assign({ t0: t, life: 1.5, a: 1, s: 1, r: 0, z: 1, follow: 1 }, p));
      if (name === 'zzz') {
        const [x, y] = this._anchor('zzz');
        ['z1', 'z2', 'z3'].forEach((k, i) => push({ tex: 'fx:' + k, x, y, w: [70, 96, 78][i], life: 3.0, delay: i * 0.55, kind: 'z', seed: Math.random() * 10, i, tag: 'zzz' }));
      } else if (name === 'exclamation') {
        const [x, y] = this._anchor('mark');
        push({ tex: 'fx:exclamation', x, y, w: 150, life: o.life || 1.3, kind: 'pop', seed: Math.random() * 10 });
      } else if (name === 'sweat') {
        const [x, y] = this._anchor('sweat');
        push({ tex: 'fx:sweat', x, y, w: 62, life: 1.7, kind: 'sweat' });
      } else if (name === 'thought') {
        const [x, y] = this._anchor('thought');
        const life = o.life || (this.state === 'thinking' ? 1e9 : 2.8);
        push({ tex: 'fx:thought-dot2', x: x - 120, y: y + 150, w: 36, life, kind: 'bubble', delay: 0, tag: 'thought' });
        push({ tex: 'fx:thought-dot1', x: x - 80, y: y + 95, w: 54, life, kind: 'bubble', delay: 0.14, tag: 'thought' });
        push({ tex: 'fx:thought', x, y, w: 300, life, kind: 'bubble', delay: 0.3, tag: 'thought', cloud: true });
        for (let i = 0; i < 3; i++) push({ tex: 'dot', x: x - 60 + i * 60, y: y + 4, w: 30, life, kind: 'dots', delay: 0.45, i, tag: 'thought' });
      } else if (name === 'sparkles') {
        const c = this._anchor('center'), n = o.count || 6;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + rnd(-0.3, 0.3), r = rnd(380, 520);
          push({ tex: 'sparkle', x: c[0] + Math.cos(a) * r * 0.95, y: c[1] + Math.sin(a) * r * 0.75, w: rnd(60, 105), life: rnd(0.9, 1.3), delay: rnd(0, 0.35), kind: 'twinkle', seed: rnd(0, 6) });
        }
      } else if (name === 'hearts') {
        const c = this._anchor('head'), n = o.count || 5;
        for (let i = 0; i < n; i++) push({ tex: 'heart', x: c[0] + (i % 2 ? 1 : -1) * rnd(170, 340), y: c[1] + rnd(140, 320), w: rnd(100, 140), life: rnd(1.6, 2.2), delay: i * 0.18 + rnd(0, 0.1), kind: 'rise', seed: rnd(0, 6) });
      } else if (name === 'tears') {
        // по капле из уголка каждого глаза текущей позы
        for (const [x, y, side] of this._eyeCorners()) push({ tex: 'tear', x: x + side * rnd(0, 6), y, w: 62, life: 1.05, delay: rnd(0, 0.12), kind: 'tear', drift: side * rnd(4, 14) });
      } else if (name === 'anger') {
        const [x, y] = this._anchor('mark');
        push({ tex: 'anger', x: x - 40, y: y + 40, w: 150, life: o.life || 2.0, kind: 'throb', tag: 'anger' });
      } else if (name === 'question') {
        const [x, y] = this._anchor('mark');
        push({ tex: 'question', x: x - 20, y, w: 130, life: o.life || 2.2, kind: 'pop', seed: Math.random() * 10 });
        push({ tex: 'question', x: x - 150, y: y + 80, w: 84, life: (o.life || 2.2) - 0.3, delay: 0.25, kind: 'pop', seed: Math.random() * 10 });
      } else if (name === 'motion') {
        const [x, y] = o.at || this._anchor('hand');
        push({ tex: 'arc', x, y, w: 90, life: 0.55, kind: 'arc', flip: o.flip ? -1 : 1, delay: o.delay || 0 });
      }
    }
    /** Уголки глаз (внешние, снизу) для слёз: из рига текущей позы. [x, y, сторона] */
    _eyeCorners() {
      // глаза позы, в которую идём (во время перехода верхний слой ещё старый)
      const pn = (this.stateDef && this.stateDef.pose) || (this.layers[this.layers.length - 1] || {}).pose;
      const rig = (pn && this.rig.rigs[this.rig.poses[pn]?.rig || pn]) || this.rig.rigs.idle;
      const ok = (e) => Array.isArray(e) && e.length >= 2;
      const eyes = ok(rig.eyes) ? rig.eyes : ok(this.rig.rigs.idle.eyes) ? this.rig.rigs.idle.eyes : [[455, 466, 64, 50], [680, 462, 64, 50]];
      const cx = (eyes[0][0] + eyes[1][0]) / 2;
      return eyes.map(([x, y, w, h]) => { const side = x < cx ? -1 : 1; return [x + side * w * 0.55, y + h * 0.75, side]; });
    }
    _clearFx(tag) { this.fx = this.fx.filter(f => f.tag !== tag || f.dying); this.fx.forEach(f => { if (f.tag === tag && !f.dying) { f.dying = this.time; } }); }
    _fadeFx(tag) { this.fx.forEach(f => { if (f.tag === tag && !f.dying) f.dying = this.time; }); }

    // ───────── вход в состояние: одноразовые события
    _onEnter(name) {
      this._fadeFx('thought'); this._fadeFx('anger'); if (name !== 'sleep') this._fadeFx('zzz');
      const sp = this.sp;
      switch (name) {
        case 'happy': this._hop(26, 0.42, 0.05); this._hop(14, 0.34, 0.55); this.effect('sparkles', { count: 5 }); sp.ahoge.kick(160); break;
        case 'laugh': this._hop(18, 0.36, 0.05); this.effect('sparkles', { count: 4 }); sp.ahoge.kick(140); break;
        case 'celebrate': this._hop(40, 0.5, 0.06); this._hop(30, 0.46, 0.72); this._hop(16, 0.36, 1.35); this.effect('sparkles', { count: 8 }); sp.ahoge.kick(200); break;
        case 'surprised': this._hop(34, 0.36, 0.0, true); this.effect('exclamation'); sp.finL.kick(120); sp.finR.kick(120); sp.ahoge.kick(-260); break;
        case 'tab-pressed': this.effect('exclamation', { life: 1.1 }); setTimeout(() => this.state === 'tab-pressed' && this.effect('sweat'), 450); sp.ahoge.kick(-200); break;
        case 'sad': case 'error': this.effect('sweat'); sp.ahoge.kick(-60); break;
        case 'thinking': this.effect('thought'); break;
        case 'greet': case 'wave': sp.ahoge.kick(90); break;
        case 'relieved': sp.ahoge.kick(60); break;
        case 'permission': this.effect('exclamation', { life: 1.2 }); sp.ahoge.kick(100); break;
        case 'ear-twitch': sp.finL.kick(140); sp.finR.kick(-100); break;
        case 'waking': sp.ahoge.kick(120); break;
        case 'listening': sp.finL.kick(90); sp.finR.kick(90); break;
        case 'low-limit': this.effect('sweat'); break;
        case 'cry': this.effect('tears'); sp.ahoge.kick(-90); sp.finL.kick(-80); sp.finR.kick(-80); break;
        case 'scared': this._hop(20, 0.26, 0.0, true); this.effect('exclamation', { life: 1.0 }); setTimeout(() => this.state === 'scared' && this.effect('sweat'), 380); sp.ahoge.kick(-280); sp.finL.kick(-140); sp.finR.kick(-140); break;
        case 'angry': this.effect('anger'); this._hop(8, 0.18, 0.05, true); this._hop(8, 0.18, 0.42, true); sp.ahoge.kick(220); sp.finL.kick(-90); sp.finR.kick(-90); break;
        case 'confused': this.effect('question'); sp.ahoge.kick(-120); sp.finL.kick(70); break;
        case 'love': this._hop(16, 0.38, 0.05); this.effect('hearts', { count: 5 }); sp.ahoge.kick(150); break;
        case 'idle': case 'attentive': this.nextIdleAct = this.stateT + rnd(2.5, 5); break;
      }
    }
    _hop(h, dur, delay = 0, sharp = false) {
      const sp = this.sp; let launched = false, landed = false;
      this._tween(delay + dur, (u) => {
        const t = u * (delay + dur) - delay; if (t < 0) return;
        const k = t / dur;
        if (!launched) { launched = true; sp.sy.kick(sharp ? 1.6 : 1.2); sp.sx.kick(sharp ? -1.0 : -0.8); }
        this.P.hop = -h * 2 * 4 * k * (1 - k); // ×2: px логические → px рига
        if (k > 0.97 && !landed) { landed = true; this._land(h / 30); }
      }, () => { this.P.hop = 0; });
    }
    _land(power) { this.sp.sy.kick(-1.4 * power); this.sp.sx.kick(1.0 * power); this.sp.ahoge.kick(-120 * power); this.sp.hairL.kick(-30 * power); this.sp.hairR.kick(30 * power); }

    // ───────── главный цикл
    _frame(now) {
      const dt = Math.min(0.05, (now - this._last) / 1000) * this.speed; this._last = now;
      this._step(dt); this._render();
      if (this.o.onTick) { try { this.o.onTick(dt, this); } catch (e) { console.error(e); } }
      this._raf = requestAnimationFrame(this._frame);
    }
    _step(dt) {
      if (!this.rig) return;
      this.time += dt; this.stateT += dt;
      const t = this.time, st = this.state, P = this.P, sp = this.sp;
      const sty = Object.assign({}, STYLE._, STYLE[st] || {});
      // завершение реакции
      if (!this.stateDef.loop && this.stateDur && this.stateT * 1000 >= this.stateDur) {
        // next (например, waking → idle) только если фоново ничего не идёт; иначе возвращаемся в фоновое
        const nx = this.stateDef.next && (this.persist === 'idle' || this.persist === 'sleep') ? this.stateDef.next : this.persist; this.play(nx === st ? 'idle' : nx);
        return this._step(0);
      }
      // твины
      for (const w of this.tw) { w.t += dt; w.fn(clamp(w.t / w.dur, 0, 1)); }
      { const fin = this.tw.filter(w => w.t >= w.dur); if (fin.length) { this.tw = this.tw.filter(w => w.t < w.dur); for (const w of fin) w.done && w.done(); } }

      // базовое «живое» движение
      const brPh = (t / sty.brT) * Math.PI * 2;
      const br = (Math.sin(brPh) * 0.5 + 0.5);           // 0..1 вдох
      P.breath = sty.br * (br - 0.35);
      P.breathX = sty.br * 0.45 * (br - 0.4);
      const sway = sty.sway * (Math.sin(t * 0.86) * 0.7 + noise1(t * 0.35, 3) * 0.6);
      let headRot = sty.head * (Math.sin(t * 1.1 + 0.6) * 0.6 + noise1(t * 0.4, 7) * 0.7) + Math.sin(brPh - 0.6) * sty.head * 0.25;
      let headX = 0, headY = -Math.sin(brPh - 0.5) * sty.br * 60;
      P.tailAmp = sty.tail * 0.55; P.tailPhase = (t / sty.tailT) * Math.PI * 2; P.tailLag = 1.7; P.tailBias = sty.tailBias + noise1(t * 0.3, 11) * 1.5;
      let finBias = sty.fin, ahogeBias = 0;
      P.extras = {};

      // взгляд
      let lx = 0, ly = 0;
      const lt = this.lookTarget || (this.pointer && t - this.pointer.t < 6 ? this.pointer : null);
      if (lt && this.viewport) {
        const [bx, by] = this._clientToBase(lt.x, lt.y);
        const f = this._anchor('center');
        lx = clamp((bx - f[0]) / 700, -1, 1); ly = clamp((by - (f[1] - 280)) / 700, -1, 1);
      } else if (this._idleLook) { lx = this._idleLook[0]; ly = this._idleLook[1]; }
      const lookOK = !['sleep', 'dragged', 'waking', 'yawn', 'look-left', 'look-right', 'walk-right', 'walk-left', 'run-right', 'run-left'].includes(st);
      sp.look.target = lookOK ? lx : 0; sp.lookY.target = lookOK ? ly : 0;
      const LX = sp.look.step(dt), LY = sp.lookY.step(dt);
      headRot += LX * 1.6; headX += LX * 5;

      // поведение по состояниям
      const s = this.stateT, ex = P.extras;
      P.walkY = 0; P.legShear = 0; P.walkLean = 0; this._walking = false;
      switch (st) {
        case 'idle': case 'attentive': case 'tail-up': case 'tail-low': this._idleBrain(dt); break;
        case 'walk-right': case 'walk-left': case 'run-right': case 'run-left': { const w = this._wkUpdate(dt); headY += w.headY; headRot += w.headRot; break; }
        case 'sleep': {
          headRot += Math.sin(brPh - 0.9) * 1.2 - 1.0; headY += Math.sin(brPh - 0.8) * 4;
          if (!this._events.z || t - this._events.z > 2.4) { this._events.z = t; this._spawnFx('zzz'); }
          break;
        }
        case 'thinking': headRot += Math.sin(s * 1.4) * 1.4; ex.hand = Math.sin(s * 5.2) * 0.8 * (Math.sin(s * 0.9) > 0.3 ? 1 : 0); break;
        case 'wave': ex.wave = Math.sin(s * 2 * Math.PI * 2.1) * 13 * sstep(0, 0.25, s) * (1 - sstep(2.0, 2.35, s));
          if (Math.floor(s * 2.1 + 0.25) !== this._events.w && s < 2.0) { this._events.w = Math.floor(s * 2.1 + 0.25); this._spawnFx('motion', { at: this._anchor('hand'), flip: this._events.w % 2 === 0 }); }
          break;
        case 'greet': ex.wave = Math.sin(s * 2 * Math.PI * 1.9) * 9 * sstep(0, 0.25, s) * (1 - sstep(1.8, 2.1, s));
          if (Math.floor(s * 1.9 + 0.25) !== this._events.w && s < 1.8) { this._events.w = Math.floor(s * 1.9 + 0.25); this._spawnFx('motion', { at: this._anchor('hand'), flip: this._events.w % 2 === 1 }); }
          break;
        case 'permission': ex.wave = Math.sin(s * 2 * Math.PI * 0.9) * 2.5 + Math.sin(s * 11) * 0.6 * (Math.sin(s * 0.8) > 0.6 ? 1 : 0); break;
        case 'celebrate': ex.arms = Math.sin(s * 2 * Math.PI * 2.4) * 3.5; break;
        case 'laugh': headRot += Math.sin(s * 2 * Math.PI * 4.2) * 0.9 * (1 - sstep(1.2, 1.8, s)); headY += Math.abs(Math.sin(s * 2 * Math.PI * 2.1)) * -6 * (1 - sstep(1.2, 1.8, s)); break;
        case 'type': {
          const k1 = Math.max(0, Math.sin(s * 2 * Math.PI * 4.3)), k2 = Math.max(0, Math.sin(s * 2 * Math.PI * 4.3 + 2.4 + Math.sin(s * 1.3)));
          const pause = sstep(0.55, 0.75, Math.sin(s * 0.7) * 0.5 + 0.5);
          ex.handL = -k1 * 5 * (1 - pause); ex.handR = -k2 * 5 * (1 - pause);
          headRot += Math.sin(s * 2 * Math.PI * 4.3) * 0.25 * (1 - pause); headY += Math.sin(s * 2 * Math.PI * 4.3) * 1.2 * (1 - pause);
          break;
        }
        case 'read': {
          const line = (s % 2.6) / 2.6, scan = line < 0.85 ? lerp(-1, 1, easeInOut(line / 0.85)) : lerp(1, -1, easeInOut((line - 0.85) / 0.15));
          P.faceScan = scan; headRot += scan * 1.1; headX += scan * 4; ex.paper = Math.sin(s * 1.7) * 2.5;
          break;
        }
        case 'search': {
          const a = s * 2 * Math.PI * 0.45; ex.lens = Math.cos(a) * 9; ex['lens.y'] = Math.sin(a * 2) * 5; headRot += Math.cos(a) * 0.8; headX += Math.cos(a) * 3;
          break;
        }
        case 'look-screen': headRot += Math.sin(s * 0.9) * 0.6; ex.laptop = Math.sin(s * 1.6) * 4; headY += Math.sin(s * 3.1) * 1.5; break;
        case 'pilot': { const nx = noise1(s * 1.3, 5), ny = noise1(s * 1.1, 9); ex.mouse = nx * 9; ex['mouse.y'] = ny * 5; headRot += nx * 0.8; break; }
        case 'listening': headRot += -1.2 + Math.sin(s * 1.2) * 1.0; if ((s % 3.6) < dt && s > 1) { sp.finL.kick(110); } break;
        case 'tab-pressed': { const k = 1 - sstep(0.15, 0.75, s); headX += Math.sin(s * 2 * Math.PI * 17) * 3.5 * k; P.extras.shiver = Math.sin(s * 2 * Math.PI * 17) * 2.5 * k; break; }
        case 'sad': case 'error': case 'low-limit': headRot += -0.9 + Math.sin(s * 0.9) * 0.4; headY += 4; if (st === 'low-limit' && Math.floor(s / 4.5) !== this._events.sw) { this._events.sw = Math.floor(s / 4.5); if (s > 1) this.effect('sweat'); } break;
        case 'relieved': {
          // глубокий вдох — и шумный выдох
          const inh = sstep(0, 0.9, s) * (1 - sstep(1.0, 1.7, s));
          P.breath += inh * 0.03 - sstep(1.0, 1.7, s) * (1 - sstep(1.9, 2.4, s)) * 0.012; headY += -inh * 8 + sstep(1.0, 1.6, s) * 5 * (1 - sstep(1.9, 2.4, s));
          if (s > 1.0 && !this._events.sp) { this._events.sp = 1; sp.ahoge.kick(-80); sp.hairL.kick(-20); sp.hairR.kick(20); }
          break;
        }
        case 'yawn': { const k = sstep(0.1, 0.8, s) * (1 - sstep(1.3, 1.8, s)); headRot += -k * 2.2; headY += -k * 6; P.breath += k * 0.02; break; }
        case 'waking': { const k = sstep(0.05, 0.6, s) * (1 - sstep(1.4, 1.9, s)); P.breath += k * 0.012; headY += -k * 10; ex.arms = Math.sin(s * 2 * Math.PI * 7) * 1.2 * k * sstep(0.5, 0.7, s); break; }
        case 'dragged': { headRot += Math.sin(t * 1.7) * 0.8; break; }
        case 'surprised': headY += -sstep(0, 0.1, s) * 6 * (1 - sstep(0.5, 1.2, s)); break;
        case 'cry': {
          // всхлипы: голова опущена и вздрагивает, слёзы капают
          const sob = Math.max(0, Math.sin(s * 2 * Math.PI * 1.7)) * (1 - sstep(this.stateDur / 1000 - 0.6, this.stateDur / 1000, s));
          headRot += -1.2 + Math.sin(s * 0.9) * 0.5; headY += 6 - sob * 4; P.breath += sob * 0.012;
          if (s < this.stateDur / 1000 - 1.1 && Math.floor(s / 0.55) !== this._events.tear) { this._events.tear = Math.floor(s / 0.55); if (s > 0.3) this.effect('tears'); }
          break;
        }
        case 'scared': { const k = 1 - sstep(1.4, 2.2, s); headX += Math.sin(s * 2 * Math.PI * 14) * 2.6 * k; headY += 3; P.extras.shiver = Math.sin(s * 2 * Math.PI * 14) * 2.2 * k; break; }
        case 'angry': {
          // мотает головой «хмф», потом демонстративно отворачивается
          const shake = 1 - sstep(0.7, 1.0, s);
          headRot += Math.sin(s * 2 * Math.PI * 3.2) * 2.6 * shake + 2.8 * sstep(0.85, 1.25, s) * (1 - sstep(2.3, 2.7, s));
          headX += 7 * sstep(0.85, 1.25, s) * (1 - sstep(2.3, 2.7, s));
          if (s > 1.4 && !this._events.anger2) { this._events.anger2 = 1; this.effect('anger', { life: 1.2 }); }
          break;
        }
        case 'confused': headRot += 3.4 * sstep(0, 0.45, s) * (1 - sstep(2.0, 2.5, s)) + Math.sin(s * 1.3) * 0.4; headX += 6 * sstep(0, 0.45, s) * (1 - sstep(2.0, 2.5, s)); break;
        case 'love': headRot += Math.sin(s * 2 * Math.PI * 0.7) * 1.6; if (s > 1.1 && !this._events.hearts2) { this._events.hearts2 = 1; this.effect('hearts', { count: 3 }); } break;
      }

      // пружины
      // голова: только лёгкое покачивание — сильные наклоны и сдвиги «тянули» шею и волосы
      P.headRot = (sp.headRot.step(dt) + headRot) * 0.4 + (this._turnRot || 0) * 0.6; sp.headRot.target = 0;
      P.headX = headX * 0.3 + this.sp.hcx.step(dt); P.headY = headY * 0.3 + this.sp.hcy.step(dt);
      P.faceX = LX * 9 + (P.faceScan || 0) * 6 + this.sp.fcx.step(dt); P.faceY = LY * 6 + this.sp.fcy.step(dt); P.faceScan = 0;
      // вторичные движения тянутся за головой
      const hv = (P.headRot - (this._prevHead ?? P.headRot)) / Math.max(dt, 1e-3); this._prevHead = P.headRot;
      const hyv = (P.headY + (P.hop || 0) - (this._prevHY ?? 0)) / Math.max(dt, 1e-3); this._prevHY = P.headY + (P.hop || 0);
      sp.ahoge.target = ahogeBias + Math.sin(t * 1.9) * 1.6 - P.headRot * 0.6; sp.ahoge.kick(-hv * 0.35 * dt * 60 * 0.06 + hyv * 0.02 * dt * 60);
      P.ahoge = sp.ahoge.step(dt) * 0.6;
      sp.finL.target = finBias + noise1(t * 0.5, 21) * 1.5; sp.finR.target = finBias + noise1(t * 0.5, 23) * 1.5;
      sp.finL.kick(hyv * 0.012 * dt * 60); sp.finR.kick(hyv * 0.012 * dt * 60);
      P.finL = sp.finL.step(dt) * 0.6; P.finR = sp.finR.step(dt) * 0.6;
      sp.hairL.target = -P.headRot * 1.4 + noise1(t * 0.6, 31) * 1.2; sp.hairR.target = -P.headRot * 1.4 + noise1(t * 0.6, 37) * 1.2;
      P.hairL = sp.hairL.step(dt); P.hairR = sp.hairR.step(dt);

      // моргание
      this._blink(dt, sty);

      // корень: прыжки, сжатия, раскачивание
      sp.sx.target = 1; sp.sy.target = 1;
      P.sx = sp.sx.step(dt); P.sy = sp.sy.step(dt);
      if (st === 'dragged') { sp.rot.target = 0; P.rot = clamp(sp.rot.step(dt) * 0.5 + Math.sin(t * 2.2) * 1.2, -DRAG_MAX_ROT, DRAG_MAX_ROT); }
      else { sp.rot.target = 0; P.rot = sp.rot.step(dt) * 0.3 + sway + (P.walkLean || 0); }
      P.rootY = (P.hop || 0) + (P.walkY || 0);
      sp.zoom.target = this.zoom > 0 ? this.zoom : 1; P.zoom = sp.zoom.step(dt);

      // эффекты
      this.fx = this.fx.filter(f => (t - f.t0 - (f.delay || 0)) < f.life && !(f.dying && (t - f.dying > 0.35 || t - f.t0 < (f.delay || 0))));
    }
    // ───────── Ходьба: цикл из 8 нарисованных кадров (rig.walk)
    // Кадры меняются в тот момент, когда опорная ступня в кадре сдвинулась назад ровно на столько,
    // сколько тело прошло вперёд (длительности кадров ∝ шагу опорной ноги), поэтому ступня в мире
    // стоит на месте. Пока кадр держится, голени чуть наклоняются назад (comp) — без «езды» ступни.
    // Старт и остановка — через позу 3/4 (turn-*); разворот — 3/4 → анфас → 3/4; шаг доигрывается
    // до кадра, где ноги рядом.
    _wkStart(name) {
      const C = this.rig.walk[name];
      this._wk = { name, C, mode: 'in', t: 0, ft: 0, idx: -1, next: null };
      [...C.frames, C.turn].forEach(p => this._ensure(p).catch(() => {}));
      this._wkShow(C.turn, 0.6);
    }
    _wkShow(pose, k = 1) {
      this._cancelTrans();
      const set = () => { this.layers = [{ pose, a: 1 }]; };
      if (this.tex.has(pose) && this.meshes.has(pose)) set(); else this._ensure(pose).then(() => { if (this._wk) set(); }).catch(() => {});
      if (k) { this.sp.sy.kick(-0.9 * k); this.sp.sx.kick(0.6 * k); this.sp.ahoge.kick(-60 * k); }
    }
    _wkReady(C) { return C.frames.every(f => this.tex.has(f) && this.meshes.has(f)); }
    _wkUpdate(dt) {
      const wk = this._wk, P = this.P, sp = this.sp;
      P.walkY = 0; P.legShear = 0; this._walking = false;
      if (!wk) return { headY: 0, headRot: 0 };
      const C = wk.C, TI = C.turnIn || 0.12, TO = C.turnOut || 0.12;
      if (wk.mode === 'in') {
        wk.t += dt;
        if (wk.t >= TI && this._wkReady(C)) { wk.mode = 'walk'; wk.t = 0; wk.ft = 0; wk.idx = -1; }
        else return { headY: 0, headRot: 0 };
      }
      if (wk.mode === 'out' || wk.mode === 'mid') {
        if (wk.mode === 'out' && wk.t === 0) this._wkShow(C.turn, 0.5);
        wk.t += dt;
        const nx = wk.next || { name: this.persist === wk.name ? 'idle' : this.persist, opts: {} };
        const toWalk = STATES[nx.name] && STATES[nx.name].walk2;
        if (wk.mode === 'out' && wk.t >= TO) {
          if (toWalk) { wk.mode = 'mid'; wk.t = 0.0001; this._wkShow('idle', 0.4); }
          else { this._wk = null; this.play(nx.name, Object.assign({}, nx.opts, { _wk: true })); }
        } else if (wk.mode === 'mid' && wk.t >= 0.12) { this._wk = null; this.play(nx.name, Object.assign({}, nx.opts, { _wk: true })); }
        return { headY: 0, headRot: 0 };
      }
      // mode 'walk'
      const run = !!(this.stateDef && this.stateDef.run);
      wk.ft += dt * this._walkRate();
      P.walkLean = run ? C.dir * 5 : 0;
      const per = C.ms.reduce((a, b) => a + b, 0) / 1000, tt = wk.ft % per;
      let idx = 0, t0 = 0;
      for (let i = 0, acc = 0; i < C.ms.length; i++) { const d = C.ms[i] / 1000; if (tt < acc + d) { idx = i; t0 = acc; break; } acc += d; }
      if (idx !== wk.idx) {
        // остановка: на кадре «проход» (ноги рядом)
        if (wk.next && wk.idx >= 0 && (idx === 2 || idx === 6)) { this.layers = [{ pose: C.frames[idx], a: 1 }]; wk.mode = 'out'; wk.t = 0; return { headY: 0, headRot: 0 }; }
        wk.idx = idx;
        this._cancelTrans();
        this.layers = [{ pose: C.frames[idx], a: 1 }];
        if (idx === 0 || idx === 4) {
          const k = run ? 1.7 : 1;
          sp.ahoge.kick(-38 * k); sp.sy.kick(-0.35 * k); sp.sx.kick(0.22 * k);
          // бег: «штрихи» движения позади раз в два шага
          if (run && idx === 0) { const c = this._anchor('center'); this._spawnFx('motion', { at: [c[0] - C.dir * 360, c[1] - 160], flip: C.dir < 0 }); }
        }
      }
      this._walking = true;
      const v = C.stride / per, D = C.adv[idx];
      P.legShear = C.dir * (C.comp ?? 0.6) * (D / 2 - v * (tt - t0));
      P.tailPhase = 2 * Math.PI * (wk.ft / per); P.tailAmp = 5; P.tailLag = 1.5; P.tailBias = 0;
      return { headY: 0, headRot: 0 };
    }
    _idleBrain(dt) {
      if (!this.o.autoIdle) return;
      const s = this.stateT;
      if (s > this.nextIdleAct) {
        const r = Math.random();
        this.nextIdleAct = s + rnd(3.5, 7.5);
        if (r < 0.22) this.play(Math.random() < 0.5 ? 'look-left' : 'look-right');
        else if (r < 0.42) { this.sp.finL.kick(rnd(80, 150)); if (Math.random() < 0.5) this.sp.finR.kick(rnd(80, 150)); }
        else if (r < 0.6) { this._idleLook = [rnd(-0.6, 0.6), rnd(-0.35, 0.25)]; setTimeout(() => { this._idleLook = null; }, rnd(900, 1800)); }
        else if (r < 0.75) { this._tailFlick = this.time; }
        else if (r < 0.85) this.blink(true);
      }
      if (this._tailFlick != null) {
        const k = this.time - this._tailFlick;
        if (k < 1.2) { this.P.tailAmp += Math.sin(k / 1.2 * Math.PI) * 7; } else this._tailFlick = null;
      }
    }
    _blink(dt, sty) {
      const P = this.P;
      if (this.blinkT < 0) {
        if (sty.blink !== false && this.state !== 'blink') {
          this.blinkAt -= dt;
          if (this.blinkAt <= 0) { this.blinkT = 0; this.doubleBlink = Math.random() < 0.18; }
        }
        P.blinkL = P.blinkR = 0; P.blinkPatch = this._forceClosed || 0;
        return;
      }
      this.blinkT += dt;
      // закрываются мгновенно (как в аниме), держим ~0.1 с, открываются мягко за ~55 мс.
      // Глаз не сжимаем: сжатие оставляло реснички на месте и давало «рваный» кадр.
      const b = this.blinkT, HOLD = 0.105, OPEN = 0.04, tot = HOLD + OPEN;
      let k = b < HOLD ? 1 : 1 - easeInOut(clamp((b - HOLD) / OPEN, 0, 1));
      if (b >= tot) {
        k = 0;
        if (this.doubleBlink) { this.doubleBlink = false; this.blinkT = -0.12; this.blinkAt = 0; } else { this.blinkT = -1; this.blinkAt = rnd(this.o.blinkMin || 2.2, Math.max(this.o.blinkMin || 2.2, this.o.blinkMax || 5.8)); }
      }
      if (this.blinkT < 0 && this.blinkAt === 0) { this.blinkT = -1; this.blinkAt = 0.11; }
      P.blinkL = P.blinkR = 0; P.blinkPatch = Math.max(k, this._forceClosed || 0);
    }

    // ───────── отрисовка
    _render() {
      const gl = this.gl; if (!this.viewport) return;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      if (!this.rig || !this.layers.length) return;
      gl.useProgram(this.prog); gl.uniformMatrix3fv(this.loc.uView, false, this.uView); gl.uniform1i(this.loc.uTex, 0);
      gl.uniform3f(this.loc.uTint, 1, 1, 1);
      gl.enable(gl.BLEND);
      const P = this.P, root = this._rootM();
      // тень под ногами (опция shadow)
      if (this.o.shadow && this.state !== 'dragged') {
        const rg = this.rig.rigs.idle, lift = Math.max(0, -(P.rootY || 0));
        const k = 1 - Math.min(0.55, lift / 160), tx = this.procTex.shadow;
        gl.bindVertexArray(this.quad.vao); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tx.t);
        gl.uniformMatrix3fv(this.loc.uModel, false, mat3mul(T(rg.cx ?? 570, (rg.ground ?? 1285) - 6), S(560 * k * (P.sx || 1), 150 * k)));
        gl.uniform1f(this.loc.uAlpha, 0.55 * k); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.bindVertexArray(null);
      }
      // эффекты позади
      this._drawFx(root, -1);
      // позы: аддитивное смешивание премультиплицированных цветов → честный кроссфейд без «просвета»
      const n = this.layers.length;
      gl.blendFunc(gl.ONE, n > 1 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
      for (let L of this.layers) {
        let m = this.meshes.get(L.pose), tx = this.tex.get(L.pose);
        if (!m || !tx) {
          this._ensure(L.pose).catch(() => {});
          if (!this._lastGood || !this.meshes.get(this._lastGood) || !this.tex.get(this._lastGood)) continue;
          L = { pose: this._lastGood, a: L.a }; m = this.meshes.get(L.pose); tx = this.tex.get(L.pose);
        } else if (n === 1) this._lastGood = L.pose;
        if (L.a <= 0.001) continue;
        tx.used = this.time;
        const PP = (L.hx || L.hy || L.fx || L.fy) ? Object.assign({}, P, { headX: P.headX + (L.hx || 0), headY: P.headY + (L.hy || 0), faceX: P.faceX + (L.fx || 0), faceY: P.faceY + (L.fy || 0) }) : P;
        this._drawMesh(m, tx, PP, root, L.a);
        const pa = n === 1 && m.patch && this.tex.has(m.patchName) ? (P.blinkPatch || 0) : 0;
        if (pa > 0.001) {
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          this._drawMesh(m.patch, this.tex.get(m.patchName), PP, root, L.a * pa);
          gl.blendFunc(gl.ONE, n > 1 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
        }
      }
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this._drawFx(root, 1);
    }
    _rootM(rootY) {
      const P = this.P, rig = this.rig.rigs.idle;
      const gx = rig.cx ?? 570, gy = rig.ground ?? 1285;
      let m = about(S(P.sx ?? 1, P.sy ?? 1), gx, gy);
      if (this.state === 'dragged') { const piv = this._anchor('grip'); m = mat3mul(about(Rz((P.rot || 0) * DEG), piv[0], piv[1]), m); }
      else m = mat3mul(about(Rz((P.rot || 0) * DEG), gx, gy), m);
      m = mat3mul(T(0, rootY != null ? rootY : (P.rootY || 0)), m);
      const z = P.zoom || 1;
      if (Math.abs(z - 1) > 1e-4) m = mat3mul(about(S(z, z), gx, gy), m);
      return m;
    }
    _drawMesh(m, tx, P, root, alpha) {
      const gl = this.gl;
      deform(m, P);
      const b = m.buf, X = m.X, Y = m.Y, UV = m.UV;
      for (let k = 0, j = 0; k < m.N; k++, j += 4) { b[j] = X[k]; b[j + 1] = Y[k]; b[j + 2] = UV[k * 2]; b[j + 3] = UV[k * 2 + 1]; }
      gl.bindVertexArray(m.vao); gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, b);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tx.t);
      gl.uniformMatrix3fv(this.loc.uModel, false, root); gl.uniform1f(this.loc.uAlpha, alpha);
      gl.drawElements(gl.TRIANGLES, m.idx.length, gl.UNSIGNED_SHORT, 0);
      gl.bindVertexArray(null);
    }
    _drawFx(root, z) {
      const gl = this.gl, t = this.time;
      gl.bindVertexArray(this.quad.vao);
      for (const f of this.fx) {
        if ((f.z || 1) !== z) continue;
        const tx = this.tex.get(f.tex) || (this.procTex && this.procTex[f.tex]); if (!tx) continue;
        const age = t - f.t0 - (f.delay || 0); if (age < 0) continue;
        const u = age / f.life; let x = f.x, y = f.y, s = 1, a = 1, r = 0;
        switch (f.kind) {
          case 'z': { const k = age / f.life; x += k * 120 + Math.sin(age * 2.4 + f.seed) * 14; y -= k * 190; s = 0.55 + 0.6 * easeOut(Math.min(1, k * 1.6)); a = sstep(0, 0.15, k) * (1 - sstep(0.6, 1, k)); r = Math.sin(age * 1.8 + f.seed) * 10 - 8; break; }
          case 'pop': { const k = age; s = k < 0.18 ? easeOut(k / 0.18) * 1.18 : 1 + 0.18 * Math.exp(-(k - 0.18) * 9) * Math.cos((k - 0.18) * 22); r = Math.sin(k * 16) * 9 * Math.exp(-k * 3.2); a = 1 - sstep(f.life - 0.3, f.life, age); y -= easeOut(Math.min(1, k / 0.2)) * 10; break; }
          case 'sweat': { const k = age / f.life; s = sstep(0, 0.15, k) * 0.2 + 0.85; y += easeInOut(sstep(0.25, 1, k)) * 40; a = sstep(0, 0.12, k) * (1 - sstep(0.75, 1, k)); r = -12; break; }
          case 'bubble': { s = age < 0.22 ? easeOut(age / 0.22) * 1.08 : 1 + 0.08 * Math.exp(-(age - 0.22) * 8) * Math.cos((age - 0.22) * 20); y += Math.sin(t * 1.6 + (f.cloud ? 0 : 1.3)) * 5; a = 1 - sstep(f.life - 0.3, f.life, age); break; }
          case 'dots': { const ph = (t * 2.2 - f.i * 0.33) % 1.6; s = 0.75 + 0.35 * Math.max(0, Math.sin(Math.min(ph, 1) * Math.PI)); y += Math.sin(t * 1.6) * 5 - Math.max(0, Math.sin(Math.min(ph, 1) * Math.PI)) * 8; a = sstep(0, 0.25, age) * (1 - sstep(f.life - 0.3, f.life, age)); break; }
          case 'twinkle': { const k = age / f.life; s = Math.sin(Math.min(1, k) * Math.PI) * (0.9 + 0.2 * Math.sin(age * 20 + f.seed)); r = age * 90 + f.seed * 30; a = 1; break; }
          case 'rise': { const k = age / f.life; y -= easeOut(k) * 230; x += Math.sin(age * 3 + f.seed) * 16; s = (k < 0.15 ? easeOut(k / 0.15) : 1) * (1 - k * 0.25); r = Math.sin(age * 2.6 + f.seed) * 12; a = 1 - sstep(0.65, 1, k); break; }
          case 'tear': { const k = age / f.life; s = 0.55 + sstep(0, 0.25, k) * 0.45; y += k * k * 170; x += f.drift * k; a = sstep(0, 0.1, k) * (1 - sstep(0.7, 1, k)); break; }
          case 'throb': { s = (age < 0.16 ? easeOut(age / 0.16) * 1.15 : 1) * (1 + 0.13 * Math.max(0, Math.sin(age * 2 * Math.PI * 2.4))); a = 1 - sstep(f.life - 0.3, f.life, age); break; }
          case 'arc': { const k = age / f.life; s = 0.8 + k * 0.4; a = sstep(0, 0.2, k) * (1 - sstep(0.5, 1, k)); x += f.flip * k * 10; break; }
        }
        if (f.dying) a *= 1 - clamp((t - f.dying) / 0.3, 0, 1);
        if (a <= 0.003 || s <= 0.003) continue;
        const ar = tx.h / tx.w, w = f.w * s, h = f.w * ar * s;
        let M = mat3mul(T(x, y), mat3mul(Rz(r * DEG), S(w * (f.flip && f.kind === 'arc' ? f.flip : 1), h)));
        if (f.follow) M = mat3mul(root, M);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tx.t);
        gl.uniformMatrix3fv(this.loc.uModel, false, M); gl.uniform1f(this.loc.uAlpha, a);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      gl.bindVertexArray(null);
    }
  }
  DeepeMascot.STATES = STATES;
  return { DeepeMascot };
});
