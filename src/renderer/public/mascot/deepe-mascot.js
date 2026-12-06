/*!
 * DeepeMascot — живой маскот «Дипи» для Chromium/Electron.
 * WebGL2: каждая поза — сетка, которую мягко деформирует риг (дыхание, голова,
 * хвост, хохолок, плавники, волосы, моргание, взгляд), переходы между позами —
 * кроссфейд с «пружинкой», эффекты — отдельные спрайты.
 * Без зависимостей. Координаты рига — в пикселях исходного холста 1200×1312
 * (это 2× от логического 600×656 из ТЗ).
 * 0.18.0: режим «Погружение» — киты-помощники отдельными слоями, пузырьки,
 * позы consult-left / consult-right / notes (см. immerse*, helperTalk).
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
  // перетекание поз: две позы нарисованы каждая в свою текстуру (с заплаткой глаз), здесь смешиваются.
  // Смесь премультиплицированных цветов: где обе позы непрозрачны, просвета нет.
  const FS_MIX = `#version 300 es
  precision mediump float; in vec2 vUV; uniform sampler2D uA; uniform sampler2D uB; uniform float uMix; out vec4 o;
  void main(){ o = mix(texture(uA, vUV), texture(uB, vUV), uMix); }`;
  const IDENT = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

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
  function steamTex() {
    // «пар из ушей»: пухлое облачко из трёх кругов с мягкой тенью
    const c = makeCanvas(160, 128), g = c.getContext('2d');
    const blobs = [[58, 74, 34], [96, 62, 38], [118, 86, 26], [80, 92, 30]];
    g.lineJoin = 'round';
    g.fillStyle = '#7d86c4';
    for (const [x, y, r] of blobs) { g.beginPath(); g.arc(x, y, r + 5, 0, Math.PI * 2); g.fill(); }
    const grd = g.createLinearGradient(0, 24, 0, 124); grd.addColorStop(0, '#ffffff'); grd.addColorStop(1, '#e3e7f7');
    g.fillStyle = grd;
    for (const [x, y, r] of blobs) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = 'rgba(255,255,255,0.9)'; g.beginPath(); g.ellipse(84, 46, 13, 7, -0.4, 0, Math.PI * 2); g.fill();
    return c;
  }
  function arcTex() {
    const c = makeCanvas(128, 128), g = c.getContext('2d');
    g.lineCap = 'round'; g.strokeStyle = '#2b2f7a'; g.lineWidth = 9;
    g.beginPath(); g.arc(20, 64, 70, -0.55, 0.55); g.stroke();
    g.lineWidth = 7; g.beginPath(); g.arc(4, 64, 100, -0.36, 0.36); g.stroke();
    return c;
  }

  function bubbleTex() {
    // пузырёк: почти прозрачная сфера с голубым ободком и бликом
    const c = makeCanvas(128, 128), g = c.getContext('2d');
    const body = g.createRadialGradient(54, 50, 6, 64, 64, 60);
    body.addColorStop(0, 'rgba(235,248,255,0.10)'); body.addColorStop(0.72, 'rgba(170,215,255,0.16)'); body.addColorStop(1, 'rgba(120,180,255,0.42)');
    g.fillStyle = body; g.beginPath(); g.arc(64, 64, 58, 0, Math.PI * 2); g.fill();
    g.lineWidth = 5.5; g.strokeStyle = 'rgba(95,150,240,0.95)'; g.beginPath(); g.arc(64, 64, 56, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,0.55)'; g.beginPath(); g.arc(64, 64, 52, 0.15 * Math.PI, 0.55 * Math.PI); g.stroke();
    g.lineCap = 'round'; g.lineWidth = 8; g.strokeStyle = 'rgba(255,255,255,0.92)'; g.beginPath(); g.arc(64, 64, 42, 1.08 * Math.PI, 1.42 * Math.PI); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.95)'; g.beginPath(); g.arc(83, 37, 5.5, 0, Math.PI * 2); g.fill();
    return c;
  }
  function checkTex() {
    // «галочка»: мятный кружок с белой галкой и тёмной обводкой
    const c = makeCanvas(128, 128), g = c.getContext('2d');
    g.fillStyle = '#2b2f7a'; g.beginPath(); g.arc(64, 64, 56, 0, Math.PI * 2); g.fill();
    const grd = g.createLinearGradient(0, 14, 0, 114); grd.addColorStop(0, '#7ff0c8'); grd.addColorStop(1, '#2fbf93');
    g.fillStyle = grd; g.beginPath(); g.arc(64, 64, 49, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.55)'; g.beginPath(); g.ellipse(44, 40, 14, 8, -0.6, 0, Math.PI * 2); g.fill();
    g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#ffffff'; g.lineWidth = 13;
    g.beginPath(); g.moveTo(37, 66); g.lineTo(56, 84); g.lineTo(91, 45); g.stroke();
    return c;
  }
  function badgeTex(text) {
    // «+N» — сколько ещё помощников не поместилось
    const c = makeCanvas(140, 112), g = c.getContext('2d');
    g.fillStyle = '#2b2f7a'; g.beginPath(); g.ellipse(70, 56, 64, 50, 0, 0, Math.PI * 2); g.fill();
    const grd = g.createLinearGradient(0, 10, 0, 100); grd.addColorStop(0, '#f2f6ff'); grd.addColorStop(1, '#cfdcff');
    g.fillStyle = grd; g.beginPath(); g.ellipse(70, 56, 57, 43, 0, 0, Math.PI * 2); g.fill();
    g.font = 'bold 54px "Segoe UI", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#2b2f7a'; g.fillText(text, 70, 60);
    return c;
  }
  const easeOutBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };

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
    // злость: своя поза (руки в боки), топает, пыхтит, пар из ушей, значок злости
    angry:       { pose: 'angry', dur: 3600 },
    // эмоции без отдельного арта: готовая поза + движение + процедурные эффекты
    cry:         { pose: 'sad', dur: 3800 },
    scared:      { pose: 'tab-pressed', dur: 2400 },
    confused:    { pose: 'thinking', dur: 2600 },
    love:        { pose: 'happy', dur: 2600 },
    // «Погружение»: слушает кита слева/справа (рука у уха), пишет в блокноте
    'consult-left':  { pose: 'consult-left', loop: true },
    'consult-right': { pose: 'consult-right', loop: true },
    notes:           { pose: 'notes', loop: true },
    // ходьба: цикл из 8 кадров (rig.walk), фоновая — идёт, пока не сменишь состояние
    'walk-right': { pose: 'walk-r1', loop: true, walk2: 'right' },
    'walk-left':  { pose: 'walk-l1', loop: true, walk2: 'left' },
    // бег (приложение Deepe): те же кадры, цикл в RUN_RATE раз чаще, корпус наклонён вперёд.
    // 'walk' и 'run' без стороны — в ту сторону, куда смотрит face().
    'run-right':  { pose: 'walk-r1', loop: true, walk2: 'right', run: true },
    'run-left':   { pose: 'walk-l1', loop: true, walk2: 'left', run: true },
  };
  /** Сколько секунд одна поза перетекает в другую (разные тела). Дольше 0,25 с переход виден как двоение. */
  const XFADE = 0.18;
  /** То же для смены выражения лица на том же теле. */
  const XFADE_FACE = 0.12;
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
    angry:      { br: 0.024, brT: 1.25, sway: 0.12, head: 0.35, tail: 9, tailT: 0.62, tailBias: 2, fin: 1.5, blink: true },
    confused:   { br: 0.014, brT: 4, sway: 0.3, head: 0.5, tail: 4, tailT: 3 },
    love:       { br: 0.02, brT: 2.8, sway: 0.45, head: 1.1, tail: 9, tailT: 1.1, fin: 4 },
    'consult-left':  { br: 0.014, brT: 3.8, sway: 0.25, head: 0.55, tail: 5, tailT: 2.5, fin: 1 },
    'consult-right': { br: 0.014, brT: 3.8, sway: 0.25, head: 0.55, tail: 5, tailT: 2.5, fin: 1 },
    notes:      { br: 0.013, brT: 3.6, sway: 0.15, head: 0.3, tail: 4, tailT: 2.9 },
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
     *   angerAfter: сколько «тыков» подряд (poke) нужно, чтобы она разозлилась (4)
     *   immerseBubbles: фоновые пузырьки в «Погружении» (true); в спокойном режиме (calm) их вдвое меньше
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
      this._imm = null;
      this._raf = 0; this._last = 0; this.manual = !!o.manual; this.speed = 1;
      // предел кадров в секунду (0: частота экрана) и во сне, где Дипи почти неподвижна
      this.maxFps = o.maxFps || 0; this.sleepFps = o.sleepFps || 0;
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
          wk.next = null; wk.stopFt = null;
          // ходьба ↔ бег в ту же сторону: шаг продолжается, меняется только темп
          if (this.state !== name) { this.state = name; this.stateDef = def; this.persist = name; }
          return this;
        }
        wk.next = { name, opts };
        if (wk.mode === 'in') { wk.mode = 'out'; wk.t = 0; }
        else if (wk.mode === 'walk' && wk.stopFt == null) wk.stopFt = this._wkStopFt();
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
    /**
     * «Тык» по Дипи (клик/тап по ней). Первые тычки — вздрагивает «ой!», если тыкать часто —
     * злится (angry). Пока злится, новый тык продлевает злость и заставляет топнуть ещё раз.
     * Раздражение само остывает за несколько секунд. Возвращает имя сыгранной реакции.
     */
    poke() {
      const t = this.time, th = this.o.angerAfter ?? 4;
      this._annoy = (this._annoy || 0) * Math.exp(-(t - (this._pokeT ?? t)) / 3.5) + 1; this._pokeT = t;
      if (this.state === 'angry') {
        this.stateDur = Math.max(this.stateDur, (this.stateT + 2.2) * 1000);
        this._hop(12, 0.18, 0, true); this.sp.ahoge.kick(200); this._angerBeat = t; this.effect('steam', { count: 1, scale: 0.85 });
        this.fx.forEach(f => { if (f.tag === 'anger' && !f.dying) f.life = Math.max(f.life, (t - f.t0) + (this.stateDur / 1000 - this.stateT) - 0.2); });
        return 'angry';
      }
      if (this._annoy >= th) { this._annoy = th * 0.5; this.play('angry'); return 'angry'; }
      this.play('tab-pressed'); return 'tab-pressed';
    }
    /** Синоним play() для фоновых состояний */
    set(name) { return this.play(name); }
    /** Моргнуть сейчас */
    blink(double = false) { this.blinkT = 0; this.doubleBlink = double; return this; }
    /** Эффект поверх: 'zzz' | 'exclamation' | 'sweat' | 'thought' | 'sparkles' | 'motion' | 'hearts' | 'tears' | 'anger' | 'question' | 'steam' | 'bubbles' | 'check' */
    effect(name, opt = {}) { if (this.o.calm && CALM_SKIP[name]) return this; this._spawnFx(name, opt); return this; }
    /** Смотреть в точку экрана (clientX/Y). null — вернуть взгляд. */
    lookAt(x, y) { this.lookTarget = x == null ? null : { x, y }; return this; }
    /** Перетаскивание (для desktop-pet): начать/двигать/отпустить */
    /** Остановить ходьбу сразу, без доигрывания шага */
    stopWalk() { this._wk = null; return this; }
    dragStart() { this._wk = null; return this._dragStart(); }
    _dragStart() { this._drag = { vx: 0, last: null }; this.play('dragged'); return this; }
    dragMove(dx) { if (!this._drag) return this; this._drag.vx = lerp(this._drag.vx, dx, 0.5); this.sp.rot.kick(-dx * 0.9); return this; }
    // в «Погружении» после приземления — снова поза этапа (пишет, слушает китов…), а не покой
    dragEnd() { if (!this._drag) return this; this._drag = null; this.persist = this._immStagePose() || 'idle'; this.play('surprised'); this._land(1.0); return this; }
    pause() { cancelAnimationFrame(this._raf); this._raf = 0; return this; }
    resume() { if (!this._raf && !this.manual) { this._last = performance.now(); this._raf = requestAnimationFrame(this._frame); } return this; }
    destroy() {
      this.pause(); this._ro && this._ro.disconnect(); this._xfadeFree();
      this._onMove && window.removeEventListener('pointermove', this._onMove);
      { const seen = new Set(); for (const t of this.tex.values()) if (!seen.has(t.t)) { seen.add(t.t); this.gl.deleteTexture(t.t); } }
      if (this.procTex) for (const t of Object.values(this.procTex)) this.gl.deleteTexture(t.t);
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
      const C = wk.C, v = C.stride / (C.ms.reduce((a, b) => a + b, 0) / 1000) * (wk.rate ?? 1);
      return C.dir * v * this._cssPerRig() * (this.speed || 1) * this._walkRate();
    }
    /** CSS-пикселей на единицу рига. */
    _cssPerRig() { return this.viewport.s / (this.canvas.width / Math.max(1, this.canvas.getBoundingClientRect().width || this.canvas.width)); }
    /** Сейчас Дипи тормозит перед остановкой (ей уже велели закончить шаг). */
    get walkBraking() { return !!(this._wk && this._wk.next); }
    /**
     * Сколько CSS-пикселей она ещё пройдёт, если начать тормозить сейчас: темп шагов падает за rampOut,
     * потом шаг доигрывается до кадра «проход» (ноги рядом). Считается тем же шагом, что и _wkUpdate,
     * поэтому приложение может начать торможение заранее и остановить окно ровно там, где встали ноги.
     * 0 — не идёт (ещё трогается с места или уже остановилась).
     */
    brakeDistance() {
      const wk = this._wk;
      if (!wk || wk.mode !== 'walk' || !this.viewport) return 0;
      const C = wk.C, per = C.ms.reduce((a, b) => a + b, 0) / 1000;
      const stop = wk.stopFt ?? this._wkStopFt();
      return C.stride / per * this._cssPerRig() * Math.max(0, stop - wk.ft);
    }
    /** Длина одного шага в CSS px (полцикла): остановки возможны только через шаг, в кадре «проход». 0 — не идёт. */
    stepLength() {
      const wk = this._wk;
      if (!wk || !this.viewport) return 0;
      return wk.C.stride / 2 * this._cssPerRig();
    }
    /**
     * Где в цикле шага (ft) она встанет, если начать тормозить сейчас: начало кадра «проход» (2 или 6)
     * после того, как темп упал до минимума. Точка запоминается при торможении (wk.stopFt), и шаг
     * обрывается ровно в ней: иначе дрожание кадров решало бы, встать сейчас или через полшага.
     */
    _wkStopFt() {
      const wk = this._wk, C = wk.C, r0 = C.minRate ?? 0.42, per = C.ms.reduce((a, b) => a + b, 0) / 1000, wr = this._walkRate();
      const starts = []; for (let i = 0, acc = 0; i < C.ms.length; i++) { starts.push(acc); acc += C.ms[i] / 1000; }
      const frameAt = (ft) => { const tt = ft % per; for (let i = C.ms.length - 1; i >= 0; i--) if (tt >= starts[i]) return i; return 0; };
      const h = 1 / 240;
      let a = wk.a, ft = wk.ft, idx = wk.idx;
      for (let n = 0; n < 4800; n++) {
        a = clamp(a - h / (C.rampOut || 0.45), 0, 1);
        ft += h * (r0 + (1 - r0) * (a * a * (3 - 2 * a))) * wr;
        const i = frameAt(ft);
        if (i !== idx) { if (a <= 0.08 && idx >= 0 && (i === 2 || i === 6)) return ft - (ft % per) + starts[i]; idx = i; }
      }
      return ft;
    }


    // ───────── «Погружение»: киты-помощники и пузырьки
    // Слой поверх любых состояний: киты плавают по бокам (до 4, остальные — значком «+N»),
    // поднимаются пузырьки. Позы режима: consult-left / consult-right (слушает кита) и notes (пишет).
    /**
     * Включить «Погружение»: киты подплывают, пузырьки. Повторный вызов меняет число китов.
     * @param {object|boolean} [o] — false: то же, что immerseEnd('stop')
     *   helpers: число участников (аналитики + проверяющие), по умолчанию 2
     *   stage:   сразу перейти в этап (см. immerseStage)
     */
    immerse(o = {}) {
      if (!this._live()) { this.ready.then(() => this.immerse(o)); return this; }
      if (o === false) return this.immerseEnd('stop');
      const n = Math.max(1, o.helpers | 0 || 2);
      const fresh = !this._imm || this._imm.ending;
      if (fresh) {
        this._imm = { t: 0, helpers: [], stage: null, stageT: 0, sideT: 0, nb: 0.2, ending: null, lastTalk: null, extra: 0, badge: null };
        this._immLoad();
        this.effect('bubbles', { count: 14, burst: true });
        this.sp.ahoge.kick(-120); this.sp.finL.kick(90); this.sp.finR.kick(90);
      }
      this._immSetCount(n);
      if (o.stage) this.immerseStage(o.stage, o);
      return this;
    }
    /** Сейчас включено «Погружение» (и ещё не уплывает) */
    get immersed() { return !!(this._imm && !this._imm.ending); }
    /**
     * Этап работы — выбирает позу и поведение китов:
     *   'prepare' — аналитики готовят варианты: слушает китов, поворачиваясь то к одному, то к другому
     *   'review'  — проверка: пишет в блокноте
     *   'consult' — повторная консультация: o.helpers = [номера слотов] — эти киты подплывают ближе
     *   'think'   — свой шаг Дипи: думает (облачко)
     *   'wait'    — ждёт ответа пользователя: смотрит на него, иногда «?»
     *   'answer'  — собирает итоговый ответ: пишет быстрее
     */
    immerseStage(stage, o = {}) {
      if (!this._live()) { this.ready.then(() => this.immerseStage(stage, o)); return this; }
      const I = this._imm; if (!I || I.ending) return this;
      I.stage = stage; I.stageT = 0; I.sideT = 0;
      const inv = new Set(stage === 'consult' ? (o.helpers || []).map(i => this._immSlot(i)) : []);
      I.helpers.forEach(h => { h.invited = inv.has(h.slot); });
      if (stage === 'prepare' || stage === 'consult') {
        const first = I.helpers.find(h => h.invited) || null;
        const side = first ? first.side : (I.lastSide || this._immPickSide());
        this._immTurn(side, true);
      } else if (stage === 'review' || stage === 'answer') this._immShow('notes');
      else if (stage === 'think') this._immShow('thinking');
      else if (stage === 'wait') { I.qT = null; this._immShow('attentive'); }
      return this;
    }
    /**
     * Кит «говорит»: открывает рот, рядом чёрточки, Дипи поворачивается к нему (в позах слушания).
     * slot — номер участника по порядку (0 — первый). o.ms — длительность (1600), o.check — галочка в блокноте.
     */
    helperTalk(slot, o = {}) {
      if (!this._live()) { this.ready.then(() => this.helperTalk(slot, o)); return this; }
      const I = this._imm; if (!I || I.ending) return this;
      const h = I.helpers.find(x => x.slot === this._immSlot(slot)); if (!h || h.mode === 'out') return this;
      h.talkT0 = this.time; h.talkDur = (o.ms ?? 1600) / 1000; h.sy.kick(-1.2); h.sx.kick(0.8); h.hopT0 = this.time;
      I.lastTalk = { side: h.side, t: this.time };
      const listening = this.state === 'consult-left' || this.state === 'consult-right' || I.stage === 'prepare' || I.stage === 'consult';
      if (listening && this.time - (I.turnT ?? -9) > 0.7) this._immTurn(h.side);
      else (h.side < 0 ? this.sp.finL : this.sp.finR).kick(120);
      if (o.check) setTimeout(() => { if (this._imm === I) this.effect('check'); }, 380);
      return this;
    }
    /** Участник недоступен: кит растерянно покачивается и роняет каплю пота */
    helperFail(slot) {
      if (!this._live()) { this.ready.then(() => this.helperFail(slot)); return this; }
      const I = this._imm; if (!I || I.ending) return this;
      const h = I.helpers.find(x => x.slot === this._immSlot(slot)); if (!h) return this;
      h.failT0 = this.time; h.talkT0 = null;
      this._spawnFx('sweat-at', { x: h.x - h.side * h.w * 0.18, y: h.y - h.w * 0.32 });
      return this;
    }
    /** Выход из «Погружения»: 'done' — ответ готов, 'fail' — ошибка, 'stop' — остановлено */
    immerseEnd(kind = 'done') {
      if (!this._live()) { this.ready.then(() => this.immerseEnd(kind)); return this; }
      const I = this._imm; if (!I || I.ending) return this;
      I.ending = { kind, t: this.time };
      this.persist = 'idle';
      I.helpers.forEach((h, i) => {
        if (kind === 'done') { h.mode = 'cheer'; h.mt = -i * 0.12; }
        else if (kind === 'fail') { h.mode = 'sink'; h.mt = -i * 0.1; }
        else { h.mode = 'out'; h.mt = -i * 0.05; h.outDur = 0.55; }
      });
      // пока держат мышкой или Дипи идёт, поза остаётся: реакцию на финал не играем, потом — покой
      const held = !!this._drag || this._walkPose();
      if (kind === 'done') { if (!held) this.play('happy'); this.effect('bubbles', { count: 16, burst: true }); }
      else if (kind === 'fail') { if (!held) this.play('sad'); }
      else {
        this.fx.forEach(f => { if (f.kind === 'bub') { const age = this.time - f.t0 - (f.delay || 0); f.life = Math.max(0.05, Math.min(f.life, age + rnd(0.1, 0.45))); } });
        if (!held && STATES[this.state] && STATES[this.state].loop) this.play('idle');
      }
      return this;
    }

    // ───────── загрузка
    async _load() {
      const o = this.o;
      this.rig = typeof o.rig === 'string' ? await (await fetch(o.base + o.rig)).json() : o.rig;
      this.procTex = { sparkle: this._texFrom(sparkleTex()), dot: this._texFrom(dotTex()), arc: this._texFrom(arcTex()), shadow: this._texFrom(shadowTex()),
        heart: this._texFrom(heartTex()), tear: this._texFrom(tearTex()), anger: this._texFrom(angerTex()), question: this._texFrom(questionTex()), steam: this._texFrom(steamTex()),
        bubble: this._texFrom(bubbleTex()), check: this._texFrom(checkTex()) };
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
        this.tex.set(name, Object.assign({}, tx, { src: meta.src, used: this.time }));
        let extra = null;
        if (!name.startsWith('@')) {
          const mm = this._mesh(name); this.meshes.set(name, mm);
          // заплатки глаз грузим вместе с позой: первое моргание в новой позе не должно «пропасть»
          extra = Promise.all([mm.patchName, mm.halfName].filter(Boolean).map(n => this._ensure(n).catch(() => {})));
        }
        this._evict();
        return extra;
      }).then(() => { this.loading.delete(name); });
      this.loading.set(name, p); return p;
    }
    _ensureFx(name) {
      const meta = this.rig.effects[name];
      return this._img(this.o.base + meta.src).then(img => { this.tex.set('fx:' + name, this._texFrom(img)); });
    }
    _evict() {
      const keep = new Set(['idle', '@blink-eyes', this.stateDef && this.stateDef.pose, this._pending, this._lastGood].filter(Boolean));
      const keepP = (f) => { keep.add(f); const bm = this.meshes.get(f); if (bm) { if (bm.patchName) keep.add(bm.patchName); if (bm.halfName) keep.add(bm.halfName); } };
      // во время ходьбы держим кадры обоих направлений — разворот без подгрузки
      if (this._wk && this.rig.walk) for (const C of Object.values(this.rig.walk)) [...C.frames, C.turn].forEach(keepP);
      for (const l of this.layers) keepP(l.pose);
      const drop = (k, v) => {
        this.tex.delete(k);
        const sh = v.src && this._srcTex && this._srcTex.get(v.src);
        if (sh) { if (--sh.refs <= 0) { this.gl.deleteTexture(v.t); this._srcTex.delete(v.src); } } else this.gl.deleteTexture(v.t);
        const m = this.meshes.get(k);
        if (m) { for (const x of [m, m.patch, m.half]) if (x) { this.gl.deleteBuffer(x.vbo); this.gl.deleteBuffer(x.ibo); this.gl.deleteVertexArray(x.vao); } this.meshes.delete(k); }
      };
      // лимит считаем только по большим текстурам поз; маленькие заплатки глаз уходят вместе со своей позой
      const big = [...this.tex.entries()].filter(([k]) => !k.startsWith('fx:') && !k.startsWith('@'));
      const cand = big.filter(([k]) => !keep.has(k)).sort((a, b) => a[1].used - b[1].used);
      let n = big.length;
      while (n > this.o.maxTextures && cand.length) { const [k, v] = cand.shift(); drop(k, v); n--; }
      const used = new Set(); for (const m of this.meshes.values()) { if (m.patchName) used.add(m.patchName); if (m.halfName) used.add(m.halfName); }
      for (const [k, v] of [...this.tex.entries()]) if (k.startsWith('@') && !used.has(k) && !keep.has(k) && !this.loading.has(k)) drop(k, v);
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
      // заплатки глаз (закрытые и полузакрытые) — отдельные маленькие сетки, которые едут вместе с лицом
      const mk = (pn) => {
        const pm = this.rig.poses[pn]; if (!pm) return null;
        const pmesh = compileRig(pm, rig); pmesh.defs = pmesh.defs.filter(d => d.kind !== 'blink');
        pmesh.vao = gl.createVertexArray(); gl.bindVertexArray(pmesh.vao);
        pmesh.vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pmesh.vbo); gl.bufferData(gl.ARRAY_BUFFER, pmesh.buf.byteLength, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(this.loc.aPos); gl.vertexAttribPointer(this.loc.aPos, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(this.loc.aUV); gl.vertexAttribPointer(this.loc.aUV, 2, gl.FLOAT, false, 16, 8);
        pmesh.ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pmesh.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, pmesh.idx, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        return pmesh;
      };
      const pn = typeof rig.blinkPatch === 'string' ? rig.blinkPatch : (rig.blinkPatch ? '@blink-eyes' : null);
      if (pn && this.rig.poses[pn]) { m.patch = mk(pn); m.patchName = pn; }
      const hn = typeof rig.halfPatch === 'string' ? rig.halfPatch : null;
      if (hn && this.rig.poses[hn]) { m.half = mk(hn); m.halfName = hn; }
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
          // одно тело, другое лицо: выражение меняется за XFADE_FACE через закрытые глаза (как моргание).
          // Без текстур перетекания или в режиме cut — мгновенно.
          const a = (this.rig.rigs[from] || {}).headShift || [0, 0], b = (this.rig.rigs[pose] || {}).headShift || [0, 0];
          const dx = a[0] - b[0];
          // голову не «доводим» деформацией: это тянуло шею, рот и концы волос
          this.sp.ahoge.kick(-dx * 5);
          if (mode === 'cut' || this._xfadeOk === false) { this.layers = [{ pose, a: 1 }]; return; }
          const A = { pose: from, a: 1, closed: true }, B = { pose, a: 0, closed: true };
          this.layers = [A, B]; this._pending = pose;
          this._tween(XFADE_FACE, (u) => { const e = easeInOut(u); A.a = 1 - e; B.a = e; }, () => {
            this._pending = null; this.layers = [{ pose, a: 1 }];
          }, 'trans');
          return;
        }
        // разные тела: лёгкое приседание и перетекание одной позы в другую за XFADE секунд.
        // Глаза на время перетекания закрыты в обеих позах (как моргание): иначе были бы видны два лица.
        // Без текстур перетекания (WebGL без framebuffer) — прежняя смена в нижней точке приседания.
        const a = (this.rig.rigs[from] || {}).headShift || [0, 0], b = (this.rig.rigs[pose] || {}).headShift || [0, 0];
        const dx = clamp((a[0] - b[0]) * 0.7, -20, 20);
        this._pending = pose;
        if (this._xfadeOk === false) {
          this.sp.sy.kick(-1.7); this.sp.sx.kick(1.15); this.sp.ahoge.kick(-90);
          this._tween(0.07, () => {}, () => {
            this._pending = null;
            this.layers = [{ pose, a: 1 }];
            this.sp.ahoge.kick(-dx * 4);
          }, 'trans');
          return;
        }
        this.sp.sy.kick(-0.9); this.sp.sx.kick(0.6); this.sp.ahoge.kick(-50);
        const A = { pose: from, a: 1, closed: true }, B = { pose, a: 0, closed: true };
        this.layers = [A, B];
        this._tween(XFADE, (u) => { const e = easeInOut(u); A.a = 1 - e; B.a = e; }, () => {
          this._pending = null;
          this.layers = [{ pose, a: 1 }];
          this.sp.ahoge.kick(-dx * 3);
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
      if (hasP(pose)) seg = [[0, pose, 0.32]];                       // сразу закрыть (в новой позе), открыть на 0.32 (~0.18 с)
      else if (hasP(from)) seg = [[0, from, -1], [0.3, pose, 0]];    // моргнуть в старой, открыть уже в новой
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

    // ───────── «Погружение»: внутреннее
    _live() { return !!(this.rig && this.procTex); }
    _immLoad() {
      const cfg = this.rig && this.rig.immerse; if (!cfg) return;
      for (const [k, src] of Object.entries(cfg.tex)) {
        if (this.tex.has('fx:' + k) || this.loading.has('fx:' + k)) continue;
        const p = this._img(this.o.base + src).then(img => { this.tex.set('fx:' + k, this._texFrom(img)); this.loading.delete('fx:' + k); }).catch(() => this.loading.delete('fx:' + k));
        this.loading.set('fx:' + k, p);
      }
    }
    /** Поза текущего этапа «Погружения»; null — режим не идёт. */
    _immStagePose() {
      const I = this._imm; if (!I || I.ending || !I.stage) return null;
      if (I.stage === 'prepare' || I.stage === 'consult') return (I.lastSide || -1) < 0 ? 'consult-left' : 'consult-right';
      if (I.stage === 'review' || I.stage === 'answer') return 'notes';
      if (I.stage === 'think') return 'thinking';
      if (I.stage === 'wait') return 'attentive';
      return null;
    }
    /** Поза режима. Пока Дипи держат мышкой или она идёт, только запоминается: включится после приземления или остановки. */
    _immShow(name) { if (this._drag || this._walkPose()) { this.persist = name; return; } this.play(name); }
    /** Идёт или бежит (поза ходьбы): позы этапов и реакции на финал не обрывают шаг. */
    _walkPose() { return !!(this.stateDef && this.stateDef.walk2); }
    /** Поза текущего этапа «Погружения» (блокнот, киты, облачко); null — режим не идёт. */
    get stagePose() { return this._immStagePose(); }
    _immSlot(i) { const I = this._imm; return Math.max(0, Math.min(i | 0, (I ? I.vis : 1) - 1)); }
    _immPickSide() {
      const I = this._imm, L = I.helpers.some(h => h.side < 0), R = I.helpers.some(h => h.side > 0);
      return L && R ? (Math.random() < 0.5 ? -1 : 1) : R ? 1 : -1;
    }
    _immTurn(side, force) {
      const I = this._imm; if (!I) return;
      const st = side < 0 ? 'consult-left' : 'consult-right';
      if (this.state !== st || force) { if (this.state !== st) this._immShow(st); }
      I.lastSide = side; I.turnT = this.time; I.sideT = 0; I.sideHold = rnd(3.2, 4.8);
    }
    _immSetCount(n) {
      const I = this._imm, slots = (this.rig.immerse && this.rig.immerse.slots) || [];
      const vis = Math.min(n, slots.length || 4); I.vis = vis;
      I.helpers.forEach(h => { if (h.slot >= vis && h.mode !== 'out') { h.mode = 'out'; h.mt = 0; h.outDur = 0.8; } });
      for (let k = 0; k < vis; k++) {
        if (I.helpers.some(h => h.slot === k && h.mode !== 'out')) continue;
        const sl = slots[k];
        I.helpers.push({ slot: k, side: sl.side, bx: sl.x, by: sl.y, w: sl.w, ph: rnd(0, 6.28), mode: 'in', mt: -k * 0.16 - 0.05,
          sx: new Spring(1, 220, 12), sy: new Spring(1, 220, 12), SX: 1, SY: 1, near: 0, invited: false, talkT0: null, talkDur: 0, failT0: null, nextPuff: rnd(1.2, 3.2), x: sl.x, y: sl.y });
      }
      const extra = Math.max(0, n - vis);
      if (extra !== I.extra) {
        I.extra = extra;
        if (this.procTex.badge) { this.gl.deleteTexture(this.procTex.badge.t); delete this.procTex.badge; }
        if (extra > 0) this.procTex.badge = this._texFrom(badgeTex('+' + extra));
      }
    }
    _immTalkEnv(side) {
      const I = this._imm; if (!I) return 0; let k = 0;
      for (const h of I.helpers) if (h.side === side && h.talkT0 != null) {
        const u = this.time - h.talkT0; if (u >= 0 && u < h.talkDur) k = Math.max(k, sstep(0, 0.12, u) * (1 - sstep(h.talkDur - 0.25, h.talkDur, u)));
      }
      return k;
    }
    _immStep(dt) {
      const I = this._imm; if (!I) return;
      const t = this.time; I.t += dt; I.stageT += dt; I.sideT += dt;
      for (const h of I.helpers) {
        h.mt += dt;
        if (h.mode === 'in' && h.mt >= 0.95) { h.mode = 'idle'; h.mt = 0; }
        else if (h.mode === 'cheer' && h.mt >= 1.25) { h.mode = 'out'; h.mt = 0; h.outDur = 0.8; }
        else if (h.mode === 'out' && h.mt >= (h.outDur || 0.8)) h.mode = 'gone';
        else if (h.mode === 'sink' && h.mt >= 1.6) h.mode = 'gone';
        h.sx.target = 1; h.sy.target = 1; h.SX = h.sx.step(dt); h.SY = h.sy.step(dt);
        h.near += ((h.invited ? 1 : 0) - h.near) * Math.min(1, dt * 3);
        if (h.talkT0 != null && t - h.talkT0 > h.talkDur) h.talkT0 = null;
        if (h.failT0 != null && t - h.failT0 > 1.4) h.failT0 = null;
        if (h.mode === 'idle' && !I.ending && (h.nextPuff -= dt) <= 0) {
          h.nextPuff = rnd(2.6, 5.5);
          const q = this._immPose(h);
          this._spawnFx('bubbles', { puff: true, x: q.x - h.side * h.w * 0.12, y: q.y - h.w * 0.3 });
        }
      }
      I.helpers = I.helpers.filter(h => h.mode !== 'gone');
      if (!I.ending) {
        // «Готовлю варианты»: слушает то одного кита, то другого
        if (I.stage === 'prepare' && (this.state === 'consult-left' || this.state === 'consult-right') && I.sideT > (I.sideHold || 4) && (!I.lastTalk || t - I.lastTalk.t > 2.2)) {
          const other = -(I.lastSide || (this.state === 'consult-left' ? -1 : 1));
          if (I.helpers.some(h => h.side === other && h.mode !== 'out')) this._immTurn(other); else { I.sideT = 0; }
        }
        // «Жду ваш ответ»: время от времени — вопросительный знак
        if (I.stage === 'wait' && this.state === 'attentive' && t - (I.qT ?? -99) > 6.5) { I.qT = t; this.effect('question', { life: 1.9 }); }
        // фоновые пузырьки
        if (this.o.immerseBubbles !== false && (I.nb -= dt) <= 0) { I.nb = rnd(0.28, 0.6) * (this.o.calm ? 2 : 1); this._spawnFx('bubbles', { stream: true }); }
      } else {
        const lim = { done: 2.6, fail: 2.3, stop: 1.0 }[I.ending.kind] || 1.5;
        if (t - I.ending.t > lim && !I.helpers.length) this._imm = null;
      }
    }
    // положение кита в момент this.time (координаты рига)
    _immPose(h) {
      const t = this.time; let x = h.bx + Math.sin(t * 0.63 + h.ph * 1.3) * 6 - h.side * 30 * h.near;
      let y = h.by + Math.sin(t * 1.7 + h.ph) * 9 * (1 + 0.4 * h.near), rot = Math.sin(t * 1.15 + h.ph) * 3.5, a = 1, s = 1, env = 0, open = false;
      const u = (d) => clamp(h.mt / d, 0, 1);
      if (h.mode === 'in') { const k = u(0.95), e = easeOutBack(k); x += h.side * 340 * (1 - e); a = sstep(0, 0.35, k); rot += h.side * 12 * (1 - k); }
      else if (h.mode === 'out') { const k = u(h.outDur || 0.8), e = k * k; x += h.side * 380 * e; a = 1 - sstep(0.55, 1, k); rot -= h.side * 10 * e; }
      else if (h.mode === 'sink') { const k = u(1.6); y += 170 * k * k; rot += h.side * 14 * k; a = 1 - sstep(0.35, 1, k); }
      else if (h.mode === 'cheer' && h.mt > 0) { const k = Math.min(h.mt, 1.05); y -= 46 * Math.abs(Math.sin(k / 1.05 * 2 * Math.PI)); rot += Math.sin(k * 2 * Math.PI * 1.9) * 8 * (1 - k / 1.05); }
      if (h.talkT0 != null) {
        const tau = t - h.talkT0, D = h.talkDur;
        env = sstep(0, 0.08, tau) * (1 - sstep(D - 0.15, D, tau));
        open = env > 0.3 && (Math.sin(tau * 2 * Math.PI * 5.2) + 0.45 * Math.sin(tau * 2 * Math.PI * 8.3 + 1)) > -0.15;
        y -= 18 * Math.max(0, Math.sin(Math.min(tau, 0.36) / 0.36 * Math.PI));
        rot += -h.side * 5 * env + Math.sin(tau * 2 * Math.PI * 2.6) * 1.5 * env;
      }
      if (h.failT0 != null) { const tf = t - h.failT0, k = clamp(tf / 1.3, 0, 1); rot += Math.sin(tf * 2 * Math.PI * 3.2) * 9 * (1 - k); y += 14 * Math.sin(Math.PI * k); }
      h.x = x; h.y = y;
      return { x, y, rot, a, s, env, open };
    }
    _immDraw() {
      const I = this._imm, cfg = this.rig.immerse; if (!I || !cfg) return;
      const gl = this.gl; gl.bindVertexArray(this.quad.vao); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.activeTexture(gl.TEXTURE0);
      const quad = (tx, x, y, w, h, rot, a, flip = 1) => {
        gl.bindTexture(gl.TEXTURE_2D, tx.t);
        gl.uniformMatrix3fv(this.loc.uModel, false, mat3mul(T(x, y), mat3mul(Rz(rot * DEG), S(w * flip, h))));
        gl.uniform1f(this.loc.uAlpha, a); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };
      let last = null;
      for (const h of [...I.helpers].sort((a, b) => a.slot - b.slot)) {
        const q = this._immPose(h); if (q.a <= 0.003) continue;
        const nm = (h.side < 0 ? 'whale-l' : 'whale-r') + (q.open ? '-talk' : '');
        const tx = this.tex.get('fx:' + nm) || this.tex.get('fx:' + (h.side < 0 ? 'whale-l' : 'whale-r')); if (!tx) continue;
        const w = h.w * q.s, hh = w * tx.h / tx.w;
        quad(tx, q.x, q.y, w * h.SX, hh * h.SY, q.rot, q.a);
        const sp = this.tex.get('fx:speech');
        if (sp && q.env > 0.04) {
          const k = h.w / 287, pw = cfg.speech.w * k * (0.85 + 0.15 * sstep(0, 0.15, q.env)) * (q.open ? 1.12 : 1);
          quad(sp, q.x + h.side * cfg.speech.dx * k, q.y + cfg.speech.dy * k, pw, pw * sp.h / sp.w, -h.side * 4, q.env * q.a, h.side < 0 ? -1 : 1);
        }
        if (h.mode !== 'out' && h.mode !== 'sink') last = { h, q };
      }
      if (I.extra > 0 && this.procTex.badge && last) {
        const { h, q } = last, b = this.procTex.badge;
        quad(b, q.x + h.side * h.w * 0.38, q.y - h.w * 0.36 + Math.sin(this.time * 2.1) * 4, 74, 74 * b.h / b.w, Math.sin(this.time * 1.3) * 4, q.a);
      }
      gl.bindVertexArray(null);
    }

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
        let [x, y] = this._anchor('thought');
        if (this._imm) x -= 110; // в «Погружении» справа вверху плавает кит — облачко чуть левее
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
        push({ tex: 'anger', x: x - 40, y: y + 40, w: o.w || 150, life: o.life || 2.0, kind: 'throb', tag: 'anger', seed: Math.random() * 6 });
      } else if (name === 'steam') {
        // пар из-под ушек: по 2 облачка с каждой стороны, вылетают вбок-вверх и тают
        const L = this._anchor('steamL'), R = this._anchor('steamR'), n = o.count || 2;
        for (let i = 0; i < n; i++) {
          for (const [p, dir] of [[L, -1], [R, 1]]) {
            push({ tex: 'steam', x: p[0] + dir * rnd(0, 14), y: p[1] + rnd(-10, 10), w: rnd(110, 140) * (o.scale || 1), life: rnd(0.75, 0.95), delay: (o.delay || 0) + i * 0.13 + rnd(0, 0.04), kind: 'steam', dir, seed: rnd(0, 6), tag: 'steam' });
          }
        }
      } else if (name === 'question') {
        const [x, y] = this._anchor('mark');
        push({ tex: 'question', x: x - 20, y, w: 130, life: o.life || 2.2, kind: 'pop', seed: Math.random() * 10 });
        push({ tex: 'question', x: x - 150, y: y + 80, w: 84, life: (o.life || 2.2) - 0.3, delay: 0.25, kind: 'pop', seed: Math.random() * 10 });
      } else if (name === 'bubbles') {
        // пузырьки «Погружения»: всплывают, покачиваются и лопаются (координаты мира, не следуют за позой)
        const bub = (p) => push(Object.assign({ tex: 'bubble', kind: 'bub', follow: 0, seed: rnd(0, 6), fr: rnd(1.3, 2.6), amp: rnd(5, 16), al: 1, z: -1 }, p));
        if (o.puff) {
          const n = Math.random() < 0.5 ? 1 : 2;
          for (let i = 0; i < n; i++) bub({ x: o.x + rnd(-8, 8), y: o.y, w: rnd(13, 24), v: rnd(70, 120), life: rnd(1.3, 2.1), delay: i * rnd(0.12, 0.3), amp: rnd(3, 7) });
        } else if (o.stream) {
          const left = Math.random() < 0.5, front = Math.random() < 0.3;
          const x = left ? rnd(-120, 300) : rnd(830, 1320), y = rnd(1120, 1320), v = rnd(105, 185);
          bub({ x, y, w: front ? rnd(18, 36) : rnd(24, 64), v, life: clamp((y + 120) / v, 3, 9), z: front ? 1 : -1, al: front ? 0.85 : 1 });
        } else {
          const n = o.count || 12;
          for (let i = 0; i < n; i++) {
            const front = Math.random() < 0.3;
            bub({ x: rnd(80, 1060), y: rnd(900, 1260), w: rnd(22, 62), v: rnd(230, 400), life: rnd(1.3, 2.3), delay: rnd(0, 0.55), z: front ? 1 : -1, al: front ? 0.85 : 1 });
          }
        }
      } else if (name === 'check') {
        const fx = (() => { const top = this.layers[this.layers.length - 1]; const rig = top && this.rig.rigs[this.rig.poses[top.pose]?.rig || top.pose]; return rig && rig.fx || {}; })();
        const [x, y] = fx.check || this._anchor('mark');
        push({ tex: 'check', x, y, w: o.w || 118, life: o.life || 1.3, kind: 'pop', seed: Math.random() * 10 });
      } else if (name === 'sweat-at') {
        push({ tex: 'fx:sweat', x: o.x, y: o.y, w: o.w || 50, life: 1.5, kind: 'sweat', follow: 0 });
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
        case 'angry': {
          // «топ!» — короткий сердитый подскок, ушки прижаты, хохолок дыбом, значок злости до конца реакции
          const D = (this.stateDur || 3600) / 1000;
          this._hop(16, 0.2, 0.09, true);
          setTimeout(() => { if (this.state === 'angry') this.effect('anger', { life: Math.max(1.2, D - 0.25), w: 165 }); }, 110);
          sp.ahoge.kick(260); sp.finL.kick(110); sp.finR.kick(110);
          this._angerBeat = null; this._squeeze = 0;
          break;
        }
        case 'confused': this.effect('question'); sp.ahoge.kick(-120); sp.finL.kick(70); break;
        case 'love': this._hop(16, 0.38, 0.05); this.effect('hearts', { count: 5 }); sp.ahoge.kick(150); break;
        case 'consult-left': sp.finL.kick(110); sp.ahoge.kick(-70); break;
        case 'consult-right': sp.finR.kick(110); sp.ahoge.kick(70); break;
        case 'notes': sp.ahoge.kick(50); break;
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
      // следующий кадр заказывается первым: pause() из onTick его отменяет
      this._raf = requestAnimationFrame(this._frame);
      // экран 144 Гц не перерисовывает Дипи 144 раза в секунду; переход позы во сне идёт на полной частоте
      const fps = this.state === 'sleep' && this.sleepFps > 0 && this.layers.length < 2 ? this.sleepFps : this.maxFps;
      if (fps > 0 && now - this._last < 750 / fps) return;
      const dt = Math.min(0.05, (now - this._last) / 1000) * this.speed; this._last = now;
      this._step(dt); this._render();
      if (this.o.onTick) { try { this.o.onTick(dt, this); } catch (e) { console.error(e); } }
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
      // текстуры перетекания живут, пока идут переходы: через 4 с без них освобождаются
      if (this._xf && this.layers.length < 2 && t - (this._xfadeUsed || 0) > 4) this._xfadeFree();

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
      const lookOK = !['sleep', 'dragged', 'waking', 'yawn', 'look-left', 'look-right', 'walk-right', 'walk-left', 'run-right', 'run-left', 'consult-left', 'consult-right', 'notes'].includes(st);
      sp.look.target = lookOK ? lx : 0; sp.lookY.target = lookOK ? ly : 0;
      const LX = sp.look.step(dt), LY = sp.lookY.step(dt);
      headRot += LX * 1.6; headX += LX * 5;

      // поведение по состояниям
      const s = this.stateT, ex = P.extras;
      P.walkY = 0; P.legShear = 0; this._walking = false; this._trem = 0; this._squeeze = 0;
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
          // Злится: «хмф!» ×2–3 — резкий выдох с паром из ушей, голова дёргается и отворачивается
          // (то в одну, то в другую сторону), тело дрожит, хвост хлещет. На втором «хмф» зажмуривается.
          // В конце — длинный выдох, остывает.
          const D = this.stateDur / 1000;
          const huffs = [0.5, 1.45, 2.45].filter(h => h < D - 0.9);
          let side = 1, tremble = 0;
          huffs.forEach((h, i) => {
            const sd = i % 2 ? -1 : 1;
            if (s >= h && !this._events['huff' + i]) {
              this._events['huff' + i] = 1; this._angerBeat = t;
              this.effect('steam', { count: i === 0 ? 3 : 2 });
              sp.headRot.kick(sd * 55); sp.ahoge.kick(-sd * 160 - 80); sp.finL.kick(90); sp.finR.kick(90);
              this._tailFlick = this.time; sp.sy.kick(-0.55); sp.sx.kick(0.35);
            }
            const u = s - h;
            if (u >= 0) { side = sd; tremble = Math.max(tremble, Math.exp(-u * 7)); }
          });
          // голова: после первого «хмф» чуть отвёрнута и задрана — «не смотрю на тебя»
          const away = sstep(0.45, 0.75, s) * (1 - sstep(D - 0.7, D - 0.15, s));
          headRot += away * side * 2.2 + Math.sin(s * 2 * Math.PI * 0.8) * 0.5;
          headX += away * side * 5; headY += -away * 3;
          // дыхание: короткий вдох — резкий выдох; в конце длинный выдох «фух»
          huffs.forEach(h => { const u = s - h; if (u > -0.25 && u < 0) P.breath += 0.016 * sstep(-0.25, -0.02, u); else if (u >= 0 && u < 0.7) P.breath -= 0.02 * Math.exp(-u * 4) * sstep(0, 0.05, u); });
          const cool = sstep(D - 0.75, D - 0.1, s);
          P.breath -= cool * 0.012 * (1 - sstep(D - 0.3, D, s)); headY += cool * 3;
          // дрожь от злости сразу после «хмф»
          this._trem = Math.sin(t * 2 * Math.PI * 15) * 0.55 * tremble;
          headX += Math.sin(t * 2 * Math.PI * 15 + 1) * 1.6 * tremble;
          // зажмуривается на втором «хмф»
          this._squeeze = huffs.length > 1 && s > huffs[1] - 0.03 && s < huffs[1] + 0.38 ? 1 : 0;
          break;
        }
        case 'confused': headRot += 3.4 * sstep(0, 0.45, s) * (1 - sstep(2.0, 2.5, s)) + Math.sin(s * 1.3) * 0.4; headX += 6 * sstep(0, 0.45, s) * (1 - sstep(2.0, 2.5, s)); break;
        case 'love': headRot += Math.sin(s * 2 * Math.PI * 0.7) * 1.6; if (s > 1.1 && !this._events.hearts2) { this._events.hearts2 = 1; this.effect('hearts', { count: 3 }); } break;
        case 'consult-left': case 'consult-right': {
          // слушает кита: голова чуть к нему, ладонь у уха «ловит» слова, ушко-плавник вздрагивает
          const side = st === 'consult-left' ? -1 : 1, k = this._immTalkEnv(side);
          headRot += side * -0.5 + Math.sin(s * 1.2) * 0.8 - side * k * 1.6; headY += k * 2;
          ex.cup = Math.sin(s * 1.5) * 0.7 - k * (2.6 + Math.sin(s * 2 * Math.PI * 2.4) * 0.8);
          if (k > 0.5 && !this._events.lk) { this._events.lk = 1; (side < 0 ? sp.finL : sp.finR).kick(140); sp.ahoge.kick(side * 60); }
          if (k < 0.1) this._events.lk = 0;
          break;
        }
        case 'notes': {
          // пишет: штрихи карандашом, паузы «перечитать», лёгкие кивки по строкам
          const fast = this._imm && this._imm.stage === 'answer' ? 1.35 : 1, c = s * fast;
          const pause = sstep(0.6, 0.8, Math.sin(c * 0.75 + 0.4) * 0.5 + 0.5);
          ex.pencil = (Math.sin(c * 2 * Math.PI * 3.1) * 2.2 + Math.sin(c * 2 * Math.PI * 6.3) * 0.7) * (1 - pause) + pause * 1.2;
          headRot += Math.sin(c * 0.9) * 0.5 - 0.3 + pause * Math.sin(s * 1.7) * 0.6; headY += Math.sin(c * 2 * Math.PI * 0.45) * 1.5;
          break;
        }
      }

      // пружины
      // голова: только лёгкое покачивание — сильные наклоны и сдвиги «тянули» шею и волосы
      P.headRot = (sp.headRot.step(dt) + headRot) * 0.4 + (this._turnRot || 0) * 0.6; sp.headRot.target = 0;
      P.headX = headX * 0.3 + this.sp.hcx.step(dt); P.headY = headY * 0.3 + this.sp.hcy.step(dt);
      P.faceX = LX * 9 + (P.faceScan || 0) * 6 + this.sp.fcx.step(dt); P.faceY = LY * 6 + this.sp.fcy.step(dt); P.faceScan = 0;
      // вторичные движения тянутся за головой
      const hv = (P.headRot - (this._prevHead ?? P.headRot)) / Math.max(dt, 1e-3); this._prevHead = P.headRot;
      const hy_ = P.headY + (P.hop || 0) + (P.walkY || 0);
      const hyv = (hy_ - (this._prevHY ?? hy_)) / Math.max(dt, 1e-3); this._prevHY = hy_;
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
      else { sp.rot.target = 0; P.rot = sp.rot.step(dt) * 0.3 + sway + (this._trem || 0) + (P.walkLean || 0); }
      P.rootY = (P.hop || 0) + (P.walkY || 0);
      sp.zoom.target = this.zoom > 0 ? this.zoom : 1; P.zoom = sp.zoom.step(dt);

      // «Погружение»
      if (this._imm) this._immStep(dt);

      // эффекты
      this.fx = this.fx.filter(f => (t - f.t0 - (f.delay || 0)) < f.life && !(f.dying && (t - f.dying > 0.35 || t - f.t0 < (f.delay || 0))));
    }
    // ───────── Ходьба: цикл из 8 нарисованных кадров (rig.walk), как в 0.15.0
    // Кадры меняются в тот момент, когда опорная ступня в кадре сдвинулась назад ровно на столько,
    // сколько тело прошло вперёд (длительности кадров ∝ шагу опорной ноги), поэтому ступня в мире
    // стоит на месте. Пока кадр держится, голени чуть наклоняются назад (comp) — без «езды» ступни.
    // Разгон и торможение: темп шагов (wk.rate) плавно растёт на старте и падает перед остановкой;
    // кадры и скорость окна (walkVelocity) масштабируются одинаково, поэтому ступни не скользят.
    // Старт и остановка — через позу 3/4 (turn-*); разворот — 3/4 → анфас → 3/4; шаг доигрывается
    // до кадра, где ноги рядом.
    _wkStart(name) {
      const C = this.rig.walk[name];
      this._wk = { name, C, mode: 'in', t: 0, ft: 0, idx: -1, next: null, stopFt: null, a: 0, rate: C.minRate ?? 0.42 };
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
      P.walkY = 0; P.legShear = 0; P.walkLean = 0; this._walking = false;
      if (!wk) return { headY: 0, headRot: 0 };
      const C = wk.C, TI = C.turnIn || 0.12, TO = C.turnOut || 0.12;
      if (wk.mode === 'in') {
        wk.t += dt;
        if (wk.t >= TI && this._wkReady(C)) { wk.mode = 'walk'; wk.t = 0; wk.ft = 0; wk.idx = -1; wk.a = 0; }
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
      // mode 'walk': темп — разгон после старта, торможение, когда попросили остановиться
      const r0 = C.minRate ?? 0.42;
      wk.a = clamp(wk.a + (wk.next ? -dt / (C.rampOut || 0.45) : dt / (C.rampIn || 0.55)), 0, 1);
      wk.rate = r0 + (1 - r0) * (wk.a * wk.a * (3 - 2 * wk.a));
      const run = !!(this.stateDef && this.stateDef.run);
      wk.ft += dt * wk.rate * this._walkRate();
      P.walkLean = run ? C.dir * 5 * wk.rate : 0;
      const per = C.ms.reduce((a, b) => a + b, 0) / 1000, tt = wk.ft % per;
      let idx = 0, t0 = 0;
      for (let i = 0, acc = 0; i < C.ms.length; i++) { const d = C.ms[i] / 1000; if (tt < acc + d) { idx = i; t0 = acc; break; } acc += d; }
      if (idx !== wk.idx) {
        // остановка: уже притормозила и дошла до кадра «проход» (ноги рядом)
        if (wk.next && wk.idx >= 0 && (idx === 2 || idx === 6) && (wk.stopFt != null ? wk.ft >= wk.stopFt - 1e-6 : wk.a <= 0.08)) { this.layers = [{ pose: C.frames[idx], a: 1 }]; wk.mode = 'out'; wk.t = 0; return { headY: 0, headRot: 0 }; }
        wk.idx = idx;
        this._cancelTrans();
        this.layers = [{ pose: C.frames[idx], a: 1 }];
        let k = 0.45 + 0.55 * wk.rate;
        if (idx === 0 || idx === 4) {
          if (run) k *= 1.7;
          sp.ahoge.kick(-38 * k); sp.sy.kick(-0.35 * k); sp.sx.kick(0.22 * k);
          // бег: «штрихи» движения позади раз в два шага
          if (run && idx === 0) { const c = this._anchor('center'); this._spawnFx('motion', { at: [c[0] - C.dir * 360, c[1] - 160], flip: C.dir < 0 }); }
        }
      }
      this._walking = true;
      const v = C.stride / per, D = C.adv[idx];
      P.legShear = C.dir * (C.comp ?? 0.6) * (D / 2 - v * (tt - t0));
      P.tailPhase = 2 * Math.PI * (wk.ft / per); P.tailAmp = 5 * (0.6 + 0.4 * wk.rate); P.tailLag = 1.5; P.tailBias = 0;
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
    // Моргание — покадровое, как в рисованной анимации (без полупрозрачных «двойных» глаз):
    //   открыт → [полузакрыт] → закрыт (~0.12 с) → [полузакрыт] → открыт.
    // Полузакрытый кадр рисуется, только если у позы есть его рисунок (rig.halfPatch); иначе — чистая смена.
    _blink(dt, sty) {
      const P = this.P;
      const hold = Math.max(this._forceClosed >= 0.5 ? 1 : 0, this._squeeze || 0);
      if (this.blinkT < 0) {
        if (sty.blink !== false && this.state !== 'blink' && !hold) {
          this.blinkAt -= dt;
          if (this.blinkAt <= 0) { this.blinkT = 0; this.doubleBlink = Math.random() < 0.16; }
        }
        P.blinkL = P.blinkR = 0; P.blinkStage = hold ? 2 : 0; P.blinkPatch = P.blinkStage === 2 ? 1 : 0;
        return;
      }
      this.blinkT += dt;
      const b = this.blinkT, H1 = 0.034, H2 = H1 + 0.085, H3 = H2 + 0.05;
      let st = b < H1 ? 1 : b < H2 ? 2 : b < H3 ? 1 : 0;
      if (b >= H3) {
        if (this.doubleBlink) { this.doubleBlink = false; this.blinkT = -1; this.blinkAt = 0.09; }
        else { this.blinkT = -1; this.blinkAt = rnd(this.o.blinkMin || 2.4, Math.max(this.o.blinkMin || 2.4, this.o.blinkMax || 6.0)); }
      }
      if (hold) st = 2;
      P.blinkL = P.blinkR = 0; P.blinkStage = st; P.blinkIn = b < H1; P.blinkPatch = st === 2 ? 1 : st === 1 ? 0.5 : 0;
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
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this._drawFx(root, -1);
      // «Погружение»: киты-помощники позади Дипи
      if (this._imm) this._immDraw();

      // перетекание двух поз: каждая в своей текстуре, потом смесь (см. FS_MIX)
      if (this.layers.length === 2 && this._xfadeOk !== false && this._renderXfade(P, root)) {
        gl.useProgram(this.prog); gl.uniformMatrix3fv(this.loc.uView, false, this.uView); gl.uniform1i(this.loc.uTex, 0);
        gl.uniform3f(this.loc.uTint, 1, 1, 1);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        this._drawFx(root, 1);
        return;
      }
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
        // заплатка глаз: полузакрытые или закрытые, целиком (без полупрозрачности)
        const stg = n === 1 ? (P.blinkStage || 0) : 0;
        if (stg) {
          let pm = null, pt = null;
          if (stg === 1 && m.half && this.tex.has(m.halfName)) { pm = m.half; pt = this.tex.get(m.halfName); }
          else if ((stg === 2 || P.blinkIn) && m.patch && this.tex.has(m.patchName)) { pm = m.patch; pt = this.tex.get(m.patchName); }
          if (pm) {
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            this._drawMesh(pm, pt, PP, root, L.a);
            gl.blendFunc(gl.ONE, n > 1 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
          }
        }
      }
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this._drawFx(root, 1);
    }
    /** Текстура размером с холст для одной позы перетекания; i — 0 или 1. */
    _xfadeTarget(i) {
      const gl = this.gl, w = this.canvas.width, h = this.canvas.height;
      const all = this._xf || (this._xf = []);
      let f = all[i];
      if (f && f.w === w && f.h === h) return f;
      if (f) { gl.deleteTexture(f.t); gl.deleteFramebuffer(f.fb); }
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (!ok) { gl.deleteTexture(t); gl.deleteFramebuffer(fb); throw new Error('framebuffer incomplete'); }
      f = all[i] = { t, fb, w, h };
      return f;
    }
    /** Освободить текстуры перетекания: между переходами они не нужны (2 × размер холста в видеопамяти). */
    _xfadeFree() {
      if (!this._xf) return;
      for (const f of this._xf) if (f) { this.gl.deleteTexture(f.t); this.gl.deleteFramebuffer(f.fb); }
      this._xf = null;
    }
    /** Нарисовать перетекание двух поз. false — нечего рисовать или WebGL не умеет: тогда обычная отрисовка. */
    _renderXfade(P, root) {
      const gl = this.gl;
      const draw = [];
      for (const L of this.layers) {
        const m = this.meshes.get(L.pose), tx = this.tex.get(L.pose);
        if (!m || !tx) { this._ensure(L.pose).catch(() => {}); return false; }
        draw.push({ L, m, tx });
      }
      try {
        if (!this.progMix) {
          const sh = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
          const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS_MIX));
          gl.bindAttribLocation(p, this.loc.aPos, 'aPos'); gl.bindAttribLocation(p, this.loc.aUV, 'aUV'); gl.linkProgram(p);
          if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
          this.progMix = p;
          this.locMix = { uView: gl.getUniformLocation(p, 'uView'), uModel: gl.getUniformLocation(p, 'uModel'), uA: gl.getUniformLocation(p, 'uA'), uB: gl.getUniformLocation(p, 'uB'), uMix: gl.getUniformLocation(p, 'uMix') };
        }
        const targets = [this._xfadeTarget(0), this._xfadeTarget(1)];
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        for (const [i, d] of draw.entries()) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, targets[i].fb);
          gl.viewport(0, 0, targets[i].w, targets[i].h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
          d.tx.used = this.time;
          const L = d.L;
          const PP = (L.hx || L.hy || L.fx || L.fy) ? Object.assign({}, P, { headX: P.headX + (L.hx || 0), headY: P.headY + (L.hy || 0), faceX: P.faceX + (L.fx || 0), faceY: P.faceY + (L.fy || 0) }) : P;
          this._drawMesh(d.m, d.tx, PP, root, 1);
          if (L.closed && d.m.patch && this.tex.has(d.m.patchName)) this._drawMesh(d.m.patch, this.tex.get(d.m.patchName), PP, root, 1);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.useProgram(this.progMix);
        gl.uniformMatrix3fv(this.locMix.uView, false, IDENT); gl.uniformMatrix3fv(this.locMix.uModel, false, S(2, 2));
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, targets[0].t); gl.uniform1i(this.locMix.uA, 0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, targets[1].t); gl.uniform1i(this.locMix.uB, 1);
        const sum = draw[0].L.a + draw[1].L.a;
        gl.uniform1f(this.locMix.uMix, sum > 0 ? draw[1].L.a / sum : 1);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(this.quad.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.bindVertexArray(null);
        gl.activeTexture(gl.TEXTURE0);
        this._xfadeUsed = this.time;
        return true;
      } catch (err) {
        console.warn('DeepeMascot: перетекание поз недоступно, смена без него', err);
        this._xfadeOk = false; this._xfadeFree();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height); gl.activeTexture(gl.TEXTURE0);
        return false;
      }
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
          case 'throb': {
            // появляется «чпок», потом пульсирует; во время злости — в такт фырканью
            const pop = age < 0.2 ? easeOut(age / 0.2) * (1 + 0.22 * Math.sin(Math.min(1, age / 0.2) * Math.PI)) : 1;
            const beat = this.state === 'angry' && this._angerBeat != null ? Math.exp(-(t - this._angerBeat) * 7) * 0.22 : 0;
            s = pop * (1 + 0.1 * Math.max(0, Math.sin(age * 2 * Math.PI * 2.2)) + beat); r = Math.sin(age * 3.1 + (f.seed || 0)) * 4;
            a = 1 - sstep(f.life - 0.3, f.life, age); break;
          }
          case 'steam': {
            const k = clamp(age / f.life, 0, 1), e = easeOut(k);
            x += f.dir * (e * 120 + Math.sin(age * 9 + f.seed) * 4); y -= e * 95 + k * k * 30;
            s = 0.45 + 0.75 * e; r = f.dir * (e * 25) + Math.sin(age * 7 + f.seed) * 6;
            a = sstep(0, 0.08, k) * (1 - sstep(0.45, 1, k)); break;
          }
          case 'arc': { const k = age / f.life; s = 0.8 + k * 0.4; a = sstep(0, 0.2, k) * (1 - sstep(0.5, 1, k)); x += f.flip * k * 10; break; }
          case 'bub': {
            // всплывает с покачиванием, в конце — «чпок»: чуть раздувается и исчезает
            const k = age / f.life, pk = sstep(0.9, 1, k);
            y -= f.v * age; x += Math.sin(age * f.fr + f.seed) * f.amp * Math.min(1, age * 1.5);
            s = sstep(0, 0.1, k) * (0.85 + 0.15 * sstep(0, 0.3, k)) * (1 + 0.45 * pk) * (1 + 0.04 * Math.sin(age * 7 + f.seed));
            a = (f.al || 1) * (1 - pk) * sstep(0, 0.06, k); r = Math.sin(age * 2 + f.seed) * 8; break;
          }
        }
        if (f.dying) a *= 1 - clamp((t - f.dying) / 0.3, 0, 1);
        if (a <= 0.003 || s <= 0.003) continue;
        const ar = tx.h / tx.w, w = f.w * s, h = f.w * ar * s;
        const fl = f.kind === 'arc' && f.flip ? f.flip : f.kind === 'steam' ? f.dir : 1;
        let M = mat3mul(T(x, y), mat3mul(Rz(r * DEG), S(w * fl, h)));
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
