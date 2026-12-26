// Browser glue: WebGL2, the 2D label layer, Web Audio and input. Arithmetic, orbits,
// torus geometry and pulses come from Blood.
const $ = (id) => document.getElementById(id);
const stage = $("stage"), glc = $("gl"), over = $("over"), ctx = over.getContext("2d");
const TAU = Math.PI * 2;
const fail = (why) => { $("fail").textContent = why; $("fail").hidden = false; };
const gl = glc.getContext("webgl2", { antialias: true, alpha: false });
let X, H;

const S = {
  tab: "walk", step: 0, fold: 0, playing: false, mod: 9, rule: 2, view: "circle", labfold: 0.5,
  yaw: 0, pitch: 0, zoom: 1, n: 1n, prev: "", hist: [1], polarity: true, sound: false, clock: 0,
  touched: -9, launches: 0, notes: 0, meshes: 0,
};

// ---- what Blood sends back ----
const data = { surface: null, tubes: null, tubeIdx: null, surfIdx: null, points: null, orbits: null, table: null };
const heard = [];
const env = {
  host_floats(slot, p, n) {
    const xs = new Float32Array(X.memory.buffer, p >>> 0, Number(n)).slice();
    if (slot === 5) { heard.push(...xs); return; }
    data[["surface", "tubes", "points", "orbits", "table"][slot]] = xs;
  },
  host_indices(slot, p, n) {
    const xs = new Uint32Array(X.memory.buffer, p >>> 0, Number(n)).slice();
    data[slot === 0 ? "surfIdx" : "tubeIdx"] = xs;
  },
};

function readOrbits(m, rule) {
  X.vx_orbits(m, rule);
  const d = data.orbits;
  const next = Array.from(d.slice(2, 2 + m));
  let at = 2 + m;
  const count = d[at++], list = [];
  for (let i = 0; i < count; i++) {
    const c = d[at++], t = d[at++];
    list.push({ cycle: Array.from(d.slice(at, at + c)), tail: Array.from(d.slice(at + c, at + c + t)) });
    at += c + t;
  }
  return { m, rule, next, list };
}
let orbit;

// ---- sound ----
let ac, master, droneGain, lastNote = 0;
const PITCH = { 1: 261.63, 2: 293.66, 4: 329.63, 8: 392, 7: 440, 5: 523.25, 3: 146.83, 6: 220, 9: 196 };
const SCALE = [0, 2, 4, 7, 9];
function audioStart() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return;
  if (!ac) {
    ac = new Audio();
    master = ac.createDynamicsCompressor();
    master.connect(ac.destination);
    droneGain = ac.createGain();
    droneGain.gain.value = 0;
    droneGain.connect(master);
    const lfo = ac.createOscillator(), depth = ac.createGain();
    lfo.frequency.value = 0.75;
    depth.gain.value = 0.018;
    lfo.connect(depth).connect(droneGain.gain);
    lfo.start();
    for (const [f, g] of [[73.42, 1], [110, 0.6], [146.83, 0.25]]) {
      const o = ac.createOscillator(), v = ac.createGain();
      o.frequency.value = f;
      v.gain.value = g;
      o.connect(v).connect(droneGain);
      o.start();
    }
  }
  ac.resume().catch(() => {});
}
function setSound(on) {
  S.sound = on;
  try {
    if (on) audioStart();
    if (droneGain) droneGain.gain.setTargetAtTime(on ? 0.04 : 0, ac.currentTime, 0.2);
  } catch { S.sound = false; }
  $("sound").setAttribute("aria-pressed", S.sound);
  $("sound").textContent = S.sound ? "♪ Sound on" : "♪ Sound off";
}
function note(digit, strong) {
  if (!S.sound || !ac || ac.state !== "running" || ac.currentTime - lastNote < 0.11) return;
  lastNote = ac.currentTime;
  S.notes++;
  const big = S.tab === "lab" && S.mod !== 9;
  const f = big ? 220 * 2 ** ((SCALE[digit % 5] + 12 * (Math.floor(digit / 5) % 2)) / 12) : PITCH[digit] || 261.63;
  const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
  o.type = "triangle";
  o.frequency.value = f;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(strong ? 0.2 : 0.09, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + 0.75);
}

// ---- WebGL ----
const HEAD = "#version 300 es\nprecision highp float;\n";
function program(vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, HEAD + src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const at = {};
  return { p, u: (n) => at[n] ?? (at[n] = gl.getUniformLocation(p, n)) };
}
let back, skin, tube, dot, meshSurf, meshTube, meshDot, atlas, tableTex;
function mesh(sizes) {
  const vao = gl.createVertexArray(), vbo = gl.createBuffer(), ibo = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  const stride = sizes.reduce((a, b) => a + b, 0) * 4;
  let off = 0;
  sizes.forEach((s, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, s, gl.FLOAT, false, stride, off); off += s * 4; });
  gl.bindVertexArray(null);
  return { vao, vbo, ibo, n: 0 };
}
function upload(m, verts, idx) {
  gl.bindVertexArray(m.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
  gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
  if (idx) { gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.DYNAMIC_DRAW); m.n = idx.length; }
}
function texture(unit, w, h, internal, format, type, src, filter) {
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  if (w) gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, src);
  else gl.texImage2D(gl.TEXTURE_2D, 0, internal, format, type, src);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === gl.NEAREST ? gl.NEAREST : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (filter === gl.LINEAR_MIPMAP_LINEAR) gl.generateMipmap(gl.TEXTURE_2D);
  return t;
}
function initGl() {
  back = program(`void main(){ vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2); gl_Position = vec4(p*2.-1., 0., 1.); }`,
    `uniform vec2 size; out vec4 o; void main(){ vec2 q = (gl_FragCoord.xy - .5*size)/size.y; float d = length(q);
    vec3 c = mix(vec3(.045,.058,.135), vec3(.008,.009,.024), smoothstep(0.,.85,d));
    o = vec4(c + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898,78.233)))*43758.5453)-.5)/255., 1.); }`);
  skin = program(`layout(location=0) in vec3 pos; layout(location=1) in vec3 nor; layout(location=2) in vec2 uv;
    uniform mat4 mvp; out vec3 P; out vec3 N; out vec2 T;
    void main(){ P=pos; N=nor; T=uv; gl_Position = mvp*vec4(pos,1.); }`,
  `in vec3 P; in vec3 N; in vec2 T; uniform vec3 eye; uniform sampler2D digits, table; uniform float mode, meridians; out vec4 o;
    void main(){
      vec3 n = normalize(N) * (gl_FrontFacing ? 1. : -1.), v = normalize(eye - P);
      float rim = pow(1. - abs(dot(n,v)), 2.5);
      float lit = .35 + .65*max(dot(n, normalize(vec3(.4,.8,.6))), 0.);
      float a = 24.*T.x + 12.*T.y, b = 24.*T.x - 12.*T.y;
      vec2 f = vec2(fract(a), fract(b)), w = fwidth(vec2(a,b));
      vec2 e = smoothstep(vec2(0.), w*1.3, min(f, 1.-f));
      float line = 1. - min(e.x, e.y);
      int ia = int(mod(floor(a), 24.)), ib = int(mod(floor(b), 12.)), strip = ib % 4;
      vec3 tint = strip == 0 ? vec3(.04,.23,.33) : strip == 2 ? vec3(.29,.16,.03) : vec3(.17,.05,.24);
      vec3 ink = strip == 0 ? vec3(.72,.97,1.) : strip == 2 ? vec3(1.,.86,.55) : vec3(1.,.68,.94);
      vec3 base = mode < .5 ? tint : vec3(.045,.065,.15);
      vec3 c = base*lit*1.25 + vec3(.20,.34,.75)*line*(mode < .5 ? .8 : .55) + vec3(.16,.42,.9)*rim*.55;
      if (mode < .5) {
        float d = texelFetch(table, ivec2(ia, ib), 0).r * 255.;
        vec2 g = f - .5;
        vec2 q = vec2((g.x+g.y)*.168 * (gl_FrontFacing ? 1. : -1.), (g.x-g.y)*.118) / .135 + .5;
        float ga = 0.;
        vec2 cq = clamp(q, 0., 1.);
        vec2 uvq = vec2((floor(d+.5) - 1. + cq.x) / 9., 1. - cq.y);
        ga = textureGrad(digits, uvq, vec2(dFdx(a)*.14, 0.), vec2(0., dFdy(b)*.6)).r;
        if (q != cq) ga = 0.;
        c = mix(c, ink*(.72+.28*lit), ga * (gl_FrontFacing ? 1. : .45));
      } else if (meridians > 0.) {
        float m = T.x*meridians, fm = fract(m);
        c += vec3(.18,.3,.6) * (1. - smoothstep(0., fwidth(m)*1.4, min(fm, 1.-fm))) * .7;
      }
      float alpha = mode > 1.5 ? clamp(line*.45 + rim*.35, 0., 1.) : 1.;
      o = vec4(c, alpha);
    }`);
  tube = program(`layout(location=0) in vec3 pos; layout(location=1) in vec3 nor; layout(location=2) in vec3 col; layout(location=3) in float along;
    uniform mat4 mvp; uniform float grow; out vec3 P; out vec3 N; out vec3 C; out float S;
    void main(){ P = pos + nor*grow; N = nor; C = col; S = along; gl_Position = mvp*vec4(P,1.); }`,
  `in vec3 P; in vec3 N; in vec3 C; in float S; uniform vec3 eye; uniform float glow, time; out vec4 o;
    void main(){ float f = abs(dot(normalize(N), normalize(eye-P)));
      float flow = .82 + .18*sin(S*190. - time*5.);
      o = glow > 0. ? vec4(C, pow(f, 3.)*glow*flow) : vec4(mix(C, vec3(1.), pow(f, 6.)*.6)*(.62+.38*f)*flow, 1.); }`);
  dot = program(`layout(location=0) in vec3 pos; layout(location=1) in vec3 col; layout(location=2) in float k;
    uniform mat4 mvp; uniform float px; out vec3 C; out float K;
    void main(){ C = col; K = k; gl_Position = mvp*vec4(pos,1.); gl_PointSize = px*(.3+.7*k)/gl_Position.w; }`,
  `in vec3 C; in float K; out vec4 o; void main(){ float d = length(gl_PointCoord-.5)*2.;
      float a = smoothstep(1., 0., d); o = vec4(C, (a*a*.75 + smoothstep(.32,.2,d)*.6)*K); }`);
  meshSurf = mesh([3, 3, 2]);
  meshTube = mesh([3, 3, 3, 1]);
  meshDot = mesh([3, 3, 1]);

  const a = document.createElement("canvas");
  a.width = 9 * 64; a.height = 64;
  const c = a.getContext("2d");
  c.fillStyle = "#000"; c.fillRect(0, 0, a.width, 64);
  c.fillStyle = "#fff"; c.font = "800 58px system-ui, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle";
  for (let d = 1; d <= 9; d++) c.fillText(String(d), d * 64 - 32, 35);
  atlas = texture(0, 0, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, a, gl.LINEAR_MIPMAP_LINEAR);
  tableTex = texture(1, 24, 12, gl.R8, gl.RED, gl.UNSIGNED_BYTE, Uint8Array.from(data.table), gl.NEAREST);
}

// ---- camera ----
let W = 1, Hh = 1, dpr = 1, mvp = new Float32Array(16), eye = [0, 0, 5];
const ease = (x) => x * x * (3 - 2 * x);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
function camera(fold, shift) {
  const bend = ease(clamp(fold * 2 - 1, 0, 1)), roll = ease(clamp(fold * 2, 0, 1));
  const pitch = clamp(bend * 0.66 + roll * 0.16 * (1 - bend) + S.pitch, -1.45, 1.45);
  const yaw = S.yaw - (1 - bend) * roll * 0.2;
  const aspect = (W * (1 - shift)) / Hh, t = Math.tan(0.3);
  const halfW = 3.35 + 0.25 * roll * (1 - bend) - 1.75 * bend, halfH = 1.6 - 0.25 * bend - 0.35 * roll * (1 - bend);
  const dist = Math.max(halfH / t, halfW / (t * aspect)) / S.zoom + 0.5 * bend;
  const cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
  eye = [dist * cp * sy, dist * sp, dist * cp * cy];
  const f = eye.map((v) => -v / dist), r = [cy, 0, -sy];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const dotp = (a) => a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2];
  const view = [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dotp(r), -dotp(u), dotp(f), 1];
  const fy = 1 / t, fx = (fy * Hh) / W, near = 0.1, far = 60;
  const proj = [fx, 0, 0, 0, 0, fy, 0, 0, -shift, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
  for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) {
    let v = 0;
    for (let k = 0; k < 4; k++) v += proj[k * 4 + row] * view[c * 4 + k];
    mvp[c * 4 + row] = v;
  }
}
function project(x, y, z) {
  const m = mvp, w = m[3] * x + m[7] * y + m[11] * z + m[15];
  return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / w * 0.5 + 0.5) * W, (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * 0.5) * Hh, w];
}

// ---- 2D diagram ----
const HUE = ["#29e0ff", "#ff3db8", "#ffd64d", "#8cff66", "#9e7aff", "#ffa824"];
let circle = { x: 0, y: 0, r: 1, nr: 10, m: 9 };
const nodeAt = (v, c = circle) => { const a = (v / c.m) * TAU - Math.PI / 2; return [c.x + c.r * Math.cos(a), c.y + c.r * Math.sin(a)]; };
function layout(m, left, top) {
  const w = W - left, h = Hh - top;
  const nr = clamp(Math.min(w, h) * (m > 18 ? 0.026 : m > 12 ? 0.036 : 0.052), 7.5, 26);
  const r = Math.max(20, Math.min(w, h) / 2 - nr - 8);
  circle = { x: left + w / 2, y: top + h / 2, r, nr, m };
}
function line(a, b, colour, width, alpha, dash) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.strokeStyle = colour;
  ctx.lineCap = "round";
  if (dash) ctx.setLineDash([5, 6]);
  for (const [w, k] of [[width * 4.5, 0.09], [width * 2.2, 0.2], [width, 1]]) {
    ctx.globalAlpha = alpha * k;
    ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke();
  }
  ctx.restore();
}
function glowDot(x, y, r, colour, alpha = 1) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.globalAlpha = alpha;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, "#fff"); g.addColorStop(0.22, colour); g.addColorStop(1, "transparent");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  ctx.restore();
}
/// A packet running round a loop of residues, one edge per beat.
function packet(loop, colour, speed, offset, sounds) {
  if (loop.length < 2) return;
  const t = (S.clock * speed + offset) % loop.length, i = Math.floor(t), k = t - i;
  const a = nodeAt(loop[i]), b = nodeAt(loop[(i + 1) % loop.length]);
  for (let j = 7; j >= 0; j--) {
    const q = Math.max(0, k - j * 0.035);
    glowDot(a[0] + (b[0] - a[0]) * q, a[1] + (b[1] - a[1]) * q, circle.nr * (0.85 - j * 0.07), colour, 1 - j * 0.11);
  }
  if (sounds && sounds.last !== i) { sounds.last = i; note(loop[i], true); }
}
const beat = { last: -1 }, beat2 = { last: -1 };
function nodes(colourOf, lit) {
  const c = circle;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `800 ${Math.round(c.nr * 1.15)}px system-ui, sans-serif`;
  for (let v = 1; v <= c.m; v++) {
    const [x, y] = nodeAt(v), col = colourOf(v), on = lit === v;
    if (on) glowDot(x, y, c.nr * 2.6, col, 0.8);
    ctx.beginPath(); ctx.arc(x, y, c.nr, 0, TAU);
    ctx.fillStyle = on ? col : "#0a0f24"; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = col; ctx.stroke();
    ctx.fillStyle = on ? "#05060f" : "#fff";
    ctx.fillText(String(v), x, y + 1);
  }
}
function ring() {
  ctx.beginPath(); ctx.arc(circle.x, circle.y, circle.r, 0, TAU);
  ctx.strokeStyle = "rgba(255,214,77,.5)"; ctx.lineWidth = 1.5; ctx.stroke();
}
const CIRCUIT = [1, 2, 4, 8, 7, 5];
const DIGIT_HUE = (v) => (v % 3 ? "#29e0ff" : "#ffd64d");

function drawStep() {
  layout(9, 0, S.step === 0 ? 30 : S.step === 2 ? 24 : 0);
  ring();
  if (S.step === 0) {
    const h = S.hist;
    for (let i = 1; i < h.length; i++) line(nodeAt(h[i - 1]), nodeAt(h[i]), i === h.length - 1 ? "#ffd64d" : "#29e0ff", 2, 0.15 + 0.85 * (i / (h.length - 1)) ** 2);
    if (h.length > 1) {
      const k = Math.min(1, (S.clock - S.moved) * 2.2), a = nodeAt(h[h.length - 2]), b = nodeAt(h[h.length - 1]);
      for (let j = 6; j >= 0; j--) { const q = Math.max(0, ease(k) - j * 0.05); glowDot(a[0] + (b[0] - a[0]) * q, a[1] + (b[1] - a[1]) * q, circle.nr * (0.9 - j * 0.09), "#ffd64d", 1 - j * 0.12); }
    }
    nodes(DIGIT_HUE, h[h.length - 1]);
  } else if (S.step === 1) {
    CIRCUIT.forEach((v, i) => line(nodeAt(v), nodeAt(CIRCUIT[(i + 1) % 6]), i % 2 ? "#ffa824" : "#29e0ff", 3, 0.9));
    packet(CIRCUIT, "#29e0ff", 1.5, 0, beat);
    packet(CIRCUIT, "#ffa824", 1.5, 3, null);
    nodes((v) => (v % 3 ? "#29e0ff" : "#46527e"));
  } else {
    CIRCUIT.forEach((v, i) => line(nodeAt(v), nodeAt(CIRCUIT[(i + 1) % 6]), "#29e0ff", 2, 0.42));
    for (const [a, b, c] of [[3, 6, "#ff3db8"], [6, 9, "#ffd64d"], [9, 3, "#ffd64d"]]) line(nodeAt(a), nodeAt(b), c, 3.5, 1);
    packet(CIRCUIT, "#29e0ff", 1.1, 0, null);
    if (S.polarity) {
      const p = X.vx_polarity(S.clock), a = nodeAt(9), b = nodeAt(p < 0 ? 3 : 6), k = Math.abs(p);
      const at = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
      glowDot(at[0], at[1], circle.nr * 1.5, p < 0 ? "#ff3db8" : "#ffd64d");
      const side = p < -0.93 ? 3 : p > 0.93 ? 6 : k < 0.07 ? 9 : 0;
      if (side && beat2.last !== side) { beat2.last = side; note(side, true); }
    }
    nodes((v) => (v % 3 ? "#29e0ff" : v === 9 ? "#ffd64d" : "#ff3db8"), S.polarity ? beat2.last : 0);
  }
}

function familyColour(v) {
  const i = orbit.list.findIndex((o) => o.cycle.includes(v) || o.tail.includes(v));
  return HUE[Math.max(0, i) % HUE.length];
}
function drawLabCircle(left) {
  layout(orbit.m, left, 0);
  ring();
  const { list, m, rule, next } = orbit;
  if (rule) {
    list.forEach((o, i) => {
      const c = HUE[i % HUE.length];
      o.cycle.forEach((v, j) => { if (o.cycle.length > 1) line(nodeAt(v), nodeAt(o.cycle[(j + 1) % o.cycle.length]), c, 2, 0.9); });
      for (const v of o.tail) line(nodeAt(v), nodeAt(next[v - 1]), c, 1.5, 0.6, true);
    });
  } else {
    list.slice(0, 6).reverse().forEach((o) => {
      const i = list.indexOf(o), n = o.cycle.length;
      o.cycle.forEach((v, j) => { const w = o.cycle[(j + 1) % n]; if (v !== w) line(nodeAt(v), nodeAt(w), HUE[i % HUE.length], i ? 1 : 2, i ? 0.22 : 0.8); });
    });
  }
  list.slice(0, rule ? 8 : 3).forEach((o, i) => packet(o.cycle, HUE[i % HUE.length], 1.6, i * 0.7, i ? null : beat));
  nodes(rule ? familyColour : (v) => (list[0].cycle.includes(v) ? HUE[0] : "#46527e"));
}

function panel() {
  const { list, m, rule } = orbit;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const name = (o) => (o.cycle.length === 1 ? "fixed" : `loop of ${o.cycle.length}`);
  const show = (xs) => (xs.length > 14 ? xs.slice(0, 13).join(" ") + " …" : xs.join(" "));
  const rows = list.slice(0, 6).map((o, i) =>
    `<li><b style="color:${HUE[i % HUE.length]}">● ${name(o)}</b> {${show(o.cycle)}}${o.tail.length ? ` <span class="tag">fed by ${show(o.tail)}</span>` : ""}</li>`);
  if (list.length > 6) rows.push(`<li class="tag">+ ${list.length - 6} more loops</li>`);
  let why;
  if (!rule) why = `1, 1, 2, 3, 5… mod ${m} repeats every <b>${list[0].cycle.length}</b> terms (Pisano period). ${list.length} pair-loops cover all ${m * m} starting pairs.`;
  else if (m === 9 && rule === 2) why = "Doubling never adds or removes a factor of 3, so <b>3 6 9</b> can never reach <b>1 2 4 5 7 8</b>.";
  else if (gcd(m, rule) === 1) why = `×${rule} shares no factor with ${m}: it is reversible, and each loop keeps one value of gcd(x, ${m}).`;
  else why = `×${rule} shares the factor ${gcd(m, rule)} with ${m}: some numbers are one-way feeders (dashed).`;
  $("panel").innerHTML = `<h2>mod ${m} · ${rule ? "×" + rule : "Fibonacci"}</h2><ul>${rows.join("")}</ul><p>${why}</p>`;
}

// ---- which scene ----
const is3d = () => (S.tab === "walk" ? S.step >= 3 : S.view !== "circle");
const hasAxis = () => S.tab === "walk" || S.mod === 9;
const useSkin = () => S.tab === "walk";
const curFold = () => (S.tab === "walk" ? (S.step === 3 ? S.fold : 1) : S.view === "morph" ? S.labfold : 1);
let meshKey = "", coilKey = "";
function ensureMesh() {
  const ck = useSkin() ? "skin" : `${S.mod}/${S.rule}`;
  if (ck !== coilKey) { coilKey = ck; X.vx_coils(H, useSkin() ? 1 : 0, S.mod, S.rule); meshKey = ""; }
  const fold = curFold(), mk = ck + "/" + fold.toFixed(4);
  if (mk === meshKey) return;
  meshKey = mk;
  X.vx_mesh(H, fold, hasAxis() ? 1 : 0);
  upload(meshSurf, data.surface, data.surfIdx);
  upload(meshTube, data.tubes, data.tubeIdx);
  S.meshes++;
}

function draw3d(dt, shift) {
  ensureMesh();
  const fold = curFold();
  camera(fold, shift);
  X.vx_step(H, dt, fold);
  const flow = S.tab === "lab" && S.view === "flow";
  gl.enable(gl.DEPTH_TEST);
  gl.depthMask(!flow);
  if (flow) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE); } else gl.disable(gl.BLEND);
  gl.useProgram(skin.p);
  gl.uniformMatrix4fv(skin.u("mvp"), false, mvp);
  gl.uniform3fv(skin.u("eye"), eye);
  gl.uniform1i(skin.u("digits"), 0);
  gl.uniform1i(skin.u("table"), 1);
  gl.uniform1f(skin.u("mode"), flow ? 2 : useSkin() ? 0 : 1);
  gl.uniform1f(skin.u("meridians"), useSkin() ? 0 : S.mod);
  gl.bindVertexArray(meshSurf.vao);
  gl.drawElements(gl.TRIANGLES, meshSurf.n, gl.UNSIGNED_INT, 0);

  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.useProgram(tube.p);
  gl.uniformMatrix4fv(tube.u("mvp"), false, mvp);
  gl.uniform3fv(tube.u("eye"), eye);
  gl.uniform1f(tube.u("time"), S.clock);
  gl.uniform1f(tube.u("grow"), 0);
  gl.uniform1f(tube.u("glow"), 0);
  gl.bindVertexArray(meshTube.vao);
  // The walkthrough keeps the digits readable: thin strip coils only on the final step.
  const coils = S.tab === "lab" || S.step === 4;
  const axisOnly = !coils;
  const axisCount = hasAxis() && fold > 0.525 ? 24 * 8 * 6 : 0;
  const drawTubes = () => gl.drawElements(gl.TRIANGLES, axisOnly ? axisCount : meshTube.n, gl.UNSIGNED_INT, axisOnly ? (meshTube.n - axisCount) * 4 : 0);
  drawTubes();
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  gl.depthMask(false);
  gl.uniform1f(tube.u("grow"), flow ? 0.05 : 0.028);
  gl.uniform1f(tube.u("glow"), (flow ? 0.55 : 0.3) * Math.min(1, 40000 / (meshTube.n || 1)));
  drawTubes();

  if (coils && data.points.length) {
    upload(meshDot, data.points);
    gl.useProgram(dot.p);
    gl.uniformMatrix4fv(dot.u("mvp"), false, mvp);
    gl.uniform1f(dot.u("px"), glc.height * (flow ? 0.34 : 0.26));
    gl.drawArrays(gl.POINTS, 0, data.points.length / 7);
  }
  gl.depthMask(true);

  for (let i = 0; i + 1 < heard.length; i += 2) if (heard[i] === 0) note(heard[i + 1], true);
  heard.length = 0;

  const bend = clamp(fold * 2 - 1, 0, 1);
  if (bend > 0.9 && hasAxis()) {
    // 3, 6 and 9 on the polar axis, with the polarity bead swinging about 9.
    const a = (bend - 0.9) * 10, p = X.vx_polarity(S.clock);
    upload(meshDot, new Float32Array([0, p * 1.45, 0, 1, 0.82, 0.3, a]));
    gl.useProgram(dot.p);
    gl.uniformMatrix4fv(dot.u("mvp"), false, mvp);
    gl.uniform1f(dot.u("px"), glc.height * 0.55);
    gl.enable(gl.BLEND); gl.depthMask(false);
    gl.drawArrays(gl.POINTS, 0, 1);
    gl.depthMask(true);
    ctx.globalAlpha = a;
    for (const [d, y, c] of [[6, 1.45, "#ff3db8"], [9, 0, "#ffd64d"], [3, -1.45, "#ff3db8"]]) label(project(0, y, 0), d, c, 11);
    ctx.globalAlpha = 1;
    if (S.tab === "walk" && S.step === 4) { const d = p < -0.93 ? 3 : p > 0.93 ? 6 : 0; if (d && beat2.last !== d) { beat2.last = d; note(d, false); } }
  }
  if (S.tab === "lab" && data.surface) {
    // Residue markers on the outer equator, read from the Blood surface.
    const s = data.surface;
    for (let v = 1; v <= S.mod; v++) {
      const i = Math.round(((v / S.mod) % 1) * 192), o = (48 * 193 + i) * 8;
      const P = [s[o], s[o + 1], s[o + 2]], N = [s[o + 3], s[o + 4], s[o + 5]];
      const facing = N[0] * (eye[0] - P[0]) + N[1] * (eye[1] - P[1]) + N[2] * (eye[2] - P[2]);
      if (S.mod > 18 && v % 3 && W < 760) continue;
      ctx.globalAlpha = facing < 0 ? 0.4 : 1;
      label(project(P[0] + N[0] * 0.14, P[1] + N[1] * 0.14, P[2] + N[2] * 0.14), v, familyColour(v), W < 760 ? 8.5 : 11);
    }
    ctx.globalAlpha = 1;
  }
}
function label([x, y], text, colour, r) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, TAU);
  ctx.fillStyle = "rgba(6,9,22,.88)"; ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = colour; ctx.stroke();
  ctx.fillStyle = "#fff"; ctx.font = `800 ${Math.round(r * 1.25)}px system-ui, sans-serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(String(text), x, y + 0.5);
}

// ---- frame ----
function resize() {
  const b = stage.getBoundingClientRect();
  W = Math.max(2, b.width); Hh = Math.max(2, b.height); dpr = Math.min(2, devicePixelRatio || 1);
  for (const c of [glc, over]) { c.width = Math.round(W * dpr); c.height = Math.round(Hh * dpr); }
}
let last = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
  last = now;
  S.clock += dt;
  if (S.step === 0 && S.tab === "walk" && S.clock - S.touched > 5 && S.clock - S.moved > 1.25) doubleOnce();
  if (S.playing) {
    S.fold = Math.min(1, S.fold + dt / 4.5);
    if (S.fold >= 1) S.playing = false;
    syncFold();
  }
  const dragging = drag.size > 0;
  if (!dragging && is3d() && curFold() > 0.999 && (S.tab === "lab" || S.step === 4)) S.yaw += dt * 0.16;
  gl.viewport(0, 0, glc.width, glc.height);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(back.p);
  gl.bindVertexArray(null);
  gl.uniform2f(back.u("size"), glc.width, glc.height);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, Hh);
  const side = S.tab === "lab" && W > 480 ? $("panel").offsetWidth + 12 : 0;
  if (is3d()) draw3d(dt, W > 480 ? side / W : 0);
  else if (S.tab === "walk") drawStep();
  else drawLabCircle(side || $("panel").offsetWidth * 0.6);
  requestAnimationFrame(frame);
}

// ---- controls ----
const CAPTIONS = [
  "<span><b>Digital roots.</b> Keep doubling, then add the digits until one is left. Tap a number to start there.</span>",
  "<span><b>The doubling circuit.</b> 1 → 2 → 4 → 8 → 7 → 5 → 1, forever. 3, 6 and 9 are never visited.</span>",
  "<span><b>The 3·6·9 set.</b> Doubling swaps 3 and 6 and holds 9. Two sets that never mix.</span>",
  "<span><b>Fold it.</b> Flat digit tiles → tube → torus. Read a cyan strip: it keeps doubling.</span>",
  "<span><b>Live vortex.</b> Cyan doubles, amber halves, 3·6·9 holds the axis. Tap the skin to fire a pulse.</span>",
];
const dots = CAPTIONS.map((_, i) => {
  const b = document.createElement("button");
  b.setAttribute("aria-label", "Step " + (i + 1));
  b.title = "Jump to a step";
  b.onclick = () => go(i);
  $("dots").append(b);
  return b;
});
function readout() {
  const el = $("read");
  el.hidden = S.tab !== "walk" || (S.step !== 0 && S.step !== 2);
  if (S.step === 2) el.innerHTML = "<i>{1 2 4 5 7 8}</i> &nbsp;∩&nbsp; <b>{3 6 9}</b> &nbsp;=&nbsp; ∅";
  else {
    const n = S.n.toString(), r = X.vx_root(S.n);
    const sum = n.length > 1 ? ` → ${[...n].join("+")} → <b>${r}</b>` : "";
    el.innerHTML = S.prev ? `${S.prev} × 2 = ${sum ? n + sum : `<b>${n}</b>`}` : `<b>${r}</b>`;
  }
}
function doubleOnce() {
  S.prev = String(S.n);
  S.n = S.n * 2n > 100000n ? BigInt(X.vx_root(S.n * 2n)) : S.n * 2n;
  const r = X.vx_root(S.n);
  S.hist.push(r);
  if (S.hist.length > 7) S.hist.shift();
  S.moved = S.clock;
  note(r, true);
  readout();
}
function pickStart(v) {
  S.n = BigInt(v); S.prev = ""; S.hist = [v]; S.moved = S.clock; S.touched = S.clock - 3.5;
  note(v, true);
  readout();
}
function syncFold() { $("fold").value = Math.round(S.fold * 100); $("play").textContent = S.playing ? "❚❚ Pause" : S.fold >= 1 ? "↺ Replay" : "▶ Fold"; }
function go(i) {
  S.step = clamp(i, 0, 4);
  S.yaw = 0; S.pitch = 0; S.zoom = 1;
  if (S.step === 3) { S.fold = 0; S.playing = true; syncFold(); } else S.playing = false;
  dots.forEach((d, j) => (j === S.step ? d.setAttribute("aria-current", "step") : d.removeAttribute("aria-current")));
  $("cap").innerHTML = CAPTIONS[S.step];
  $("prev").disabled = S.step === 0;
  $("next").textContent = S.step === 4 ? "Open Lab ›" : "Next ›";
  $("next").title = S.step === 4 ? "Open the free-play Lab" : "Previous or next step (arrow keys also work)";
  for (const el of $("extra").children) el.hidden = Number(el.dataset.step) !== S.step;
  $("navsep").hidden = S.step === 1;
  S.moved = S.clock;
  readout();
}
const CHIP_TIPS = {
  mods: "How many numbers sit on the ring (5 to 36)",
  rules: "The jump rule: multiply by 2, 3, 5, or 7, or add the last two (Fibonacci)",
  views: "Flat ring, half-folded, closed torus, glowing trails",
};
function chips(host, items, get, set) {
  const all = items.map(([value, text]) => {
    const b = document.createElement("button");
    b.textContent = text;
    b.dataset.value = value;
    b.onclick = () => set(value);
    b.title = CHIP_TIPS[host];
    $(host).append(b);
    return [value, b];
  });
  return () => all.forEach(([v, b]) => b.setAttribute("aria-pressed", v === get()));
}
let syncMods, syncRules, syncViews;
function labChanged() {
  orbit = readOrbits(S.mod, S.rule);
  $("mod").value = S.mod;
  syncMods(); syncRules(); syncViews();
  $("labfold").hidden = S.view !== "morph";
  beat.last = -1;
  panel();
}
function tab(name) {
  S.tab = name; S.yaw = 0; S.pitch = 0; S.zoom = 1; S.playing = false;
  $("tab-walk").setAttribute("aria-pressed", name === "walk");
  $("tab-lab").setAttribute("aria-pressed", name === "lab");
  $("walk").hidden = name !== "walk";
  $("lab").hidden = name !== "lab";
  $("panel").hidden = name !== "lab";
  if (name === "lab") labChanged(); else go(S.step);
  readout();
  resize();
}

function tap(x, y) {
  if (!is3d()) {
    if (S.tab === "walk" && S.step === 0) for (let v = 1; v <= 9; v++) {
      const [a, b] = nodeAt(v);
      if (Math.hypot(a - x, b - y) < circle.nr * 1.6) return pickStart(v);
    }
    return;
  }
  // Nearest front-facing surface vertex, then the coil that runs closest to it.
  const s = data.surface;
  let best = 24 * 24, hit = -1;
  for (let o = 0; o < s.length; o += 8) {
    if (s[o + 3] * (eye[0] - s[o]) + s[o + 4] * (eye[1] - s[o + 1]) + s[o + 5] * (eye[2] - s[o + 2]) <= 0) continue;
    const [px, py, w] = project(s[o], s[o + 1], s[o + 2]);
    const d = (px - x) ** 2 + (py - y) ** 2 + w * 4;
    if (d < best) { best = d; hit = o; }
  }
  if (hit >= 0) launch(s[hit + 6], s[hit + 7]);
}
function launch(u, v) {
  const b = ((Math.floor(24 * u - 12 * v) % 12) + 12) % 12;
  const coil = useSkin() ? Math.round(b / 2) % 6 : Math.floor(v * 6) % Math.max(1, Math.min(12, orbit.list.length));
  X.vx_launch(H, coil, u);
  S.launches++;
  const d = useSkin() ? data.table[(Math.floor(24 * u + 12 * v) % 24) + 24 * b] : orbit.list[0].cycle[0];
  lastNote = 0;
  note(d, true);
}

const drag = new Map();
let moved = 0;
const at = (e) => { const b = over.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
over.onpointerdown = (e) => { over.setPointerCapture(e.pointerId); if (!drag.size) moved = 0; drag.set(e.pointerId, at(e)); };
over.onpointermove = (e) => {
  if (!drag.has(e.pointerId)) return;
  const p = at(e), q = drag.get(e.pointerId);
  if (drag.size === 2) {
    const other = [...drag].find(([id]) => id !== e.pointerId)[1];
    S.zoom = clamp(S.zoom * (Math.hypot(p[0] - other[0], p[1] - other[1]) / Math.max(1, Math.hypot(q[0] - other[0], q[1] - other[1]))), 0.55, 2.6);
    moved += 99;
  } else {
    moved += Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (is3d()) { S.yaw -= (p[0] - q[0]) * 0.008; S.pitch = clamp(S.pitch + (p[1] - q[1]) * 0.008, -2, 1.4); }
  }
  drag.set(e.pointerId, p);
};
over.onpointerup = (e) => { if (drag.delete(e.pointerId) && moved < 6) tap(...at(e)); };
over.onpointercancel = (e) => drag.delete(e.pointerId);
over.addEventListener("wheel", (e) => { e.preventDefault(); if (is3d()) S.zoom = clamp(S.zoom * Math.exp(-e.deltaY * 0.0012), 0.55, 2.6); }, { passive: false });

$("prev").onclick = () => go(S.step - 1);
$("next").onclick = () => (S.step === 4 ? ((S.view = "torus"), tab("lab")) : go(S.step + 1));
$("tab-walk").onclick = () => tab("walk");
$("tab-lab").onclick = () => tab("lab");
$("sound").onclick = () => setSound(!S.sound);
$("double").onclick = () => { S.touched = S.clock; doubleOnce(); };
$("polar").onclick = () => { S.polarity = !S.polarity; $("polar").setAttribute("aria-pressed", S.polarity); };
$("play").onclick = () => { if (S.fold >= 1) S.fold = 0; S.playing = !S.playing; syncFold(); };
$("fold").oninput = (e) => { S.playing = false; S.fold = e.target.value / 100; syncFold(); };
$("launch").onclick = () => launch((S.launches * 0.137 + 0.5) % 1, (S.launches * 0.291 + 0.5) % 1);
$("mod").oninput = (e) => { S.mod = Number(e.target.value); labChanged(); };
$("labfold").oninput = (e) => { S.labfold = e.target.value / 100; };
addEventListener("keydown", (e) => {
  if (!$("help").hidden) return;
  if (S.tab !== "walk" || e.target.tagName === "INPUT") return;
  if (e.key === "ArrowRight") go(S.step + 1);
  if (e.key === "ArrowLeft") go(S.step - 1);
});
addEventListener("visibilitychange", () => { if (ac) (document.hidden ? ac.suspend() : S.sound && ac.resume())?.catch?.(() => {}); });
glc.addEventListener("webglcontextlost", (e) => { e.preventDefault(); fail("Graphics context lost. Reload the page."); });

async function boot() {
  if (!gl) return fail("This needs WebGL2.");
  const bytes = Uint8Array.from(atob(WASM), (c) => c.charCodeAt(0));
  const module = await WebAssembly.compile(bytes);
  // The Blood runtime imports some symbols this page never reaches.
  const imports = {};
  for (const i of WebAssembly.Module.imports(module)) (imports[i.module] ??= {})[i.name] = env[i.name] ?? (() => 0);
  X = (await WebAssembly.instantiate(module, imports)).exports;
  X.__wasm_call_ctors?.();
  H = X.vx_open();
  initGl();
  syncMods = chips("mods", [9, 12, 16, 18, 24, 36].map((v) => [v, String(v)]), () => S.mod, (v) => { S.mod = v; labChanged(); });
  syncRules = chips("rules", [[2, "×2"], [3, "×3"], [5, "×5"], [7, "×7"], [0, "Fibonacci"]], () => S.rule, (v) => { S.rule = v; labChanged(); });
  syncViews = chips("views", [["circle", "2D Circle"], ["morph", "Morph"], ["torus", "3D Torus"], ["flow", "Coil Flow"]], () => S.view, (v) => { S.view = v; S.yaw = 0; S.pitch = 0; labChanged(); });
  orbit = readOrbits(9, 2);
  S.moved = 0;
  new ResizeObserver(resize).observe(stage);
  resize();
  go(0);
  requestAnimationFrame(frame);
  window.__vortex = { state: S, ready: true, orbit: () => orbit, audio: () => ac?.state ?? "none" };
}
boot().catch((e) => { console.error(e); fail("Could not start: " + e.message); });

// ---- "How it works" explainer sheet (pure DOM; no Blood/WASM calls) ----
const help = $("help"), helpBtn = $("help-btn"), helpBack = $("help-back");
const HELP_SHOW = [0, 1, 4]; // sheet step -> walkthrough step (0-based)
let helpStep = 0;
function showHelpStep(i) {
  helpStep = clamp(i, 0, 2);
  help.querySelectorAll("[data-p]").forEach((p) => (p.hidden = Number(p.dataset.p) !== helpStep));
  help.querySelectorAll("[data-t]").forEach((b) => {
    const on = Number(b.dataset.t) === helpStep;
    b.setAttribute("aria-selected", on);
    b.tabIndex = on ? 0 : -1;
  });
  help.querySelectorAll(".h-dots i").forEach((d, j) => d.classList.toggle("on", j === helpStep));
  help.querySelector(".h-prev").disabled = helpStep === 0;
  help.querySelector(".h-next").textContent = helpStep === 2 ? "Done" : "Next ›";
  help.querySelector(".h-body").scrollTop = 0;
}
function openHelp() {
  help.hidden = false; helpBack.hidden = false;
  helpBtn.setAttribute("aria-expanded", "true");
  showHelpStep(0);
  help.querySelector('[data-t="0"]').focus();
}
function closeHelp() {
  if (help.hidden) return;
  help.hidden = true; helpBack.hidden = true;
  helpBtn.setAttribute("aria-expanded", "false");
  helpBtn.focus();
}
helpBtn.onclick = () => (help.hidden ? openHelp() : closeHelp());
helpBack.onclick = closeHelp;
help.querySelector(".h-close").onclick = closeHelp;
help.querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => showHelpStep(Number(b.dataset.t))));
help.querySelector(".h-prev").onclick = () => showHelpStep(helpStep - 1);
help.querySelector(".h-next").onclick = () => (helpStep === 2 ? closeHelp() : showHelpStep(helpStep + 1));
help.querySelector(".h-show").onclick = () => {
  const target = HELP_SHOW[helpStep];
  $("tab-walk").click();
  while (S.step < target) $("next").click();
  while (S.step > target) $("prev").click();
  closeHelp();
};
addEventListener("keydown", (e) => {
  if (help.hidden) return;
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeHelp(); return; }
  if (e.key === "Tab") {
    const items = [...help.querySelectorAll("button")].filter((b) => !b.disabled && b.tabIndex >= 0 && b.getClientRects().length);
    const first = items[0], last = items[items.length - 1];
    if (!help.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
}, true);
const placeHelp = () => document.documentElement.style.setProperty("--stage-bottom", stage.getBoundingClientRect().bottom + "px");
placeHelp();
new ResizeObserver(placeHelp).observe(stage);
