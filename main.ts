// Rubik's Cube Solver v3 — two-phase Kociemba-style solver, written fresh.
// Reads /input/i001..i010/cube.txt (54-letter Kociemba facelet strings),
// writes /output/<id>/solution.txt (space-separated half-turn-metric moves).
// Deterministic: every limit is a node count, never wall-clock time, so two
// runs write byte-identical output. Node 22, no dependencies, no network.
//
// Design notes (v3 vs the Dec 1 v2 entry):
// - Phase-1 search carries twist, flip, slice and corner permutation
//   incrementally (all genuine coordinates); the edge coordinates ep8/ep4 are
//   read off a cloned cube at each G1 state, because they are not coordinates
//   outside G1.
// - G1 states found at one phase-1 depth are collected, ranked by their
//   phase-2 lower bound, and tried best-first, so the cap tightens early.
// - One node budget is shared across the whole set and split by what is left,
//   so easy cubes hand their unused budget to the hard ones.

const fs = require('node:fs');
const path = require('node:path');

const FACES = 'URFDLB';
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];
const INV_MOVE = [2, 1, 0, 5, 4, 3, 8, 7, 6, 11, 10, 9, 14, 13, 12, 17, 16, 15];
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U,R,F,D,L,B
const faceOf = (m) => (m / 3) | 0;

// ---- Cubie model (standard Kociemba/cubejs face turns, U R F D L B) ----
// A move is face*3 + power (0 quarter clockwise, 1 half, 2 counter-clockwise).
// Each entry is the permutation/orientation change of one clockwise face turn:
// newCubie[to] = oldCubie[from[to]] with the orientation delta added.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Per-move (18) cubie tables, built from BASIC by repeated application.
const CP_M = [], CO_M = [], EP_M = [], EO_M = [];
for (let f = 0; f < 6; f++) {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let p = 0; p < 3; p++) {
    const b = BASIC[f];
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let i = 0; i < 8; i++) { ncp[i] = cp[b.cp[i]]; nco[i] = (co[b.cp[i]] + b.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = ep[b.ep[i]]; neo[i] = (eo[b.ep[i]] + b.eo[i]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
    CP_M.push(cp.slice()); CO_M.push(co.slice()); EP_M.push(ep.slice()); EO_M.push(eo.slice());
  }
}

function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
function applyMove(c, m) {
  const cp = CP_M[m], co = CO_M[m], ep = EP_M[m], eo = EO_M[m];
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = c.cp[cp[i]]; nco[i] = (c.co[cp[i]] + co[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = c.ep[ep[i]]; neo[i] = (c.eo[ep[i]] + eo[i]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
  return c;
}
function applyMoves(c, moves) { for (const m of moves) applyMove(c, m); return c; }
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) out[i] = INV_MOVE[moves[moves.length - 1 - i]];
  return out;
}

// ---- Facelet conversion (Kociemba order U,R,F,D,L,B) ----
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

function faceletsToCube(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) throw new Error('bad facelet string');
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const a = s[CORNER_FACELET[i][0]], b = s[CORNER_FACELET[i][1]], cc = s[CORNER_FACELET[i][2]];
    let found = -1, ori = 0;
    for (let j = 0; j < 8; j++) {
      const col = CORNER_COLOR[j];
      for (let o = 0; o < 3; o++) {
        if (col[(3 - o) % 3] === a && col[(4 - o) % 3] === b && col[(5 - o) % 3] === cc) { found = j; ori = o; }
      }
    }
    if (found < 0) throw new Error('bad corner at ' + i);
    cp[i] = found; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let found = -1, ori = 0;
    for (let j = 0; j < 12; j++) {
      const col = EDGE_COLOR[j];
      if (col[0] === a && col[1] === b) { found = j; ori = 0; }
      if (col[1] === a && col[0] === b) { found = j; ori = 1; }
    }
    if (found < 0) throw new Error('bad edge at ' + i);
    ep[i] = found; eo[i] = ori;
  }
  return { cp, co, ep, eo };
}

// ---- Whole-cube rotations (for extra search views) ----
// A facelet (face,row,col) maps to 3D (x,y,z) with U=+y, F=+z, R=+x, then a
// rotation permutes positions and normals, and maps back to a facelet.
function faceletXYZ(face, r, c) {
  const u = c - 1, v = r - 1;
  switch (face) {
    case 'U': return [u, 1, v];
    case 'D': return [u, -1, -v];
    case 'F': return [u, -v, 1];
    case 'B': return [-u, -v, -1];
    case 'R': return [1, -v, -u];
    case 'L': return [-1, -v, u];
  }
  throw new Error('face ' + face);
}
function xyzToFacelet(x, y, z, nx, ny, nz) {
  if (ny === 1) return ['U', z + 1, x + 1];
  if (ny === -1) return ['D', 1 - z, x + 1];
  if (nz === 1) return ['F', 1 - y, x + 1];
  if (nz === -1) return ['B', 1 - y, 1 - x];
  if (nx === 1) return ['R', 1 - y, 1 - z];
  return ['L', 1 - y, z + 1];
}
const FACE_NORMAL = { U: [0, 1, 0], D: [0, -1, 0], F: [0, 0, 1], B: [0, 0, -1], R: [1, 0, 0], L: [-1, 0, 0] };
const ROT = {
  id: (x, y, z) => [x, y, z],
  fwd: (x, y, z) => [x, z, -y], // U->F, F->D, D->B, B->U
  right: (x, y, z) => [-z, y, x], // U->R, R->D, D->L, L->U
};
function rotationPerm(rot) {
  const perm = new Array(54);
  for (let fi = 0; fi < 6; fi++) {
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const i = fi * 9 + r * 3 + c;
      const [x, y, z] = faceletXYZ(FACES[fi], r, c);
      const n = FACE_NORMAL[FACES[fi]];
      const [nx, ny, nz] = rot(x, y, z);
      const [nnx, nny, nnz] = rot(n[0], n[1], n[2]);
      const [nf, nr, nc] = xyzToFacelet(nx, ny, nz, nnx, nny, nnz);
      perm[i] = FACES.indexOf(nf) * 9 + nr * 3 + nc;
    }
  }
  return perm;
}
function rotateCube(c, rotName) {
  const fl = cubeToFacelets(c).split('');
  const perm = rotationPerm(ROT[rotName]);
  const nf = new Array(54);
  for (let i = 0; i < 54; i++) nf[perm[i]] = fl[i];
  return faceletsToCube(nf.join(''));
}
function rotationFaceMap(rotName) {
  const perm = rotationPerm(ROT[rotName]);
  const map = new Array(6);
  for (let fi = 0; fi < 6; fi++) map[fi] = Math.floor(perm[fi * 9 + 4] / 9);
  return map; // map[face] = face the rotation sends it to
}

// ---- Kociemba coordinates ----
function twistOf(c) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + c.co[i]; return t; }
function flipOf(c) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i]; return f; }
function Cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
const SLICE_EDGES = new Set([8, 9, 10, 11]); // FR, FL, BL, BR
function sliceOf(c) {
  // Colex rank of the 4 positions holding slice edges; solved has rank 494,
  // so store 494-rank to make the solved coordinate 0.
  const pos = [];
  for (let i = 0; i < 12; i++) if (SLICE_EDGES.has(c.ep[i])) pos.push(i);
  let rank = 0;
  for (let k = 0; k < 4; k++) rank += Cnk(pos[k], k + 1);
  return 494 - rank;
}
function permRank(p) {
  let r = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    r = r * (n - i) + smaller;
  }
  return r;
}
function fact(n) { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; }
function unpermRank(rank, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  let r = rank;
  for (let i = 0; i < n; i++) {
    const f = fact(n - 1 - i);
    const idx = Math.floor(r / f);
    r -= idx * f;
    p[i] = avail.splice(idx, 1)[0];
  }
  return p;
}
function cpOf(c) { return permRank(c.cp); }
function ep8Of(c) {
  const p = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] < 8) p.push(c.ep[i]);
  return permRank(p);
}
function ep4Of(c) {
  const p = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) p.push(c.ep[i] - 8);
  return permRank(p);
}

// ---- Coordinate move tables, built from canonical representatives ----
function cubeFromTwist(t) {
  const c = solvedCube();
  for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; t = (t / 3) | 0; }
  let s = 0; for (let i = 0; i < 7; i++) s += c.co[i];
  c.co[7] = (3 - (s % 3)) % 3;
  return c;
}
function cubeFromFlip(f) {
  const c = solvedCube();
  for (let i = 10; i >= 0; i--) { c.eo[i] = f % 2; f = (f / 2) | 0; }
  let s = 0; for (let i = 0; i < 11; i++) s += c.eo[i];
  c.eo[11] = s % 2;
  return c;
}
function cubeFromSlice(s) {
  const c = solvedCube();
  const pos = [];
  let rem = 494 - s;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (Cnk(n + 1, k) <= rem) n++;
    pos.push(n);
    rem -= Cnk(n, k);
  }
  pos.sort((a, b) => a - b);
  const others = [];
  for (let i = 0; i < 12; i++) if (!pos.includes(i)) others.push(i);
  const ep = new Array(12);
  for (let k = 0; k < 4; k++) ep[pos[k]] = 8 + k;
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let k = 0; k < 8; k++) ep[others[k]] = rest[k];
  c.ep = ep;
  return c;
}
function cubeFromCp(p) {
  const c = solvedCube();
  c.cp = unpermRank(p, 8);
  return c;
}
function cubeFromEp8(p) {
  const c = solvedCube();
  const perm = unpermRank(p, 8);
  const ep = new Array(12);
  for (let k = 0; k < 8; k++) ep[k] = perm[k];
  for (let k = 0; k < 4; k++) ep[8 + k] = 8 + k;
  c.ep = ep;
  return c;
}
function cubeFromEp4(p) {
  const c = solvedCube();
  const perm = unpermRank(p, 4);
  const ep = new Array(12);
  for (let k = 0; k < 8; k++) ep[k] = k;
  for (let k = 0; k < 4; k++) ep[8 + k] = 8 + perm[k];
  c.ep = ep;
  return c;
}
function buildMoveTable(size, fromCoord, toCoord, directAll) {
  // Flat Int32Array, row stride 18. For genuine coordinates (twist, flip,
  // slice, corner permutation) only the six quarter turns are built by
  // applying the move to a representative cube; the half and counter turns
  // follow by composing the quarter-turn row with itself. That composition
  // is INVALID for ep8/ep4: they are not coordinates outside G1 (a move can
  // swap an edge between the slice and the other slots), so their rows are
  // built directly for all 18 moves (directAll).
  const tab = new Int32Array(size * 18);
  if (directAll) {
    for (let v = 0; v < size; v++) {
      for (let m = 0; m < 18; m++) {
        const c = fromCoord(v);
        applyMove(c, m);
        tab[v * 18 + m] = toCoord(c);
      }
    }
    return tab;
  }
  for (let v = 0; v < size; v++) {
    for (let fi = 0; fi < 6; fi++) {
      const m = fi * 3;
      const c = fromCoord(v);
      applyMove(c, m);
      tab[v * 18 + m] = toCoord(c);
    }
  }
  for (let v = 0; v < size; v++) {
    for (let fi = 0; fi < 6; fi++) {
      const q = tab[v * 18 + fi * 3];
      const h = tab[q * 18 + fi * 3];
      tab[v * 18 + fi * 3 + 1] = h;
      tab[v * 18 + fi * 3 + 2] = tab[h * 18 + fi * 3];
    }
  }
  return tab;
}
const TWIST_M = buildMoveTable(2187, cubeFromTwist, twistOf);
const FLIP_M = buildMoveTable(2048, cubeFromFlip, flipOf);
const SLICE_M = buildMoveTable(495, cubeFromSlice, sliceOf);
const CP_T = buildMoveTable(40320, cubeFromCp, cpOf);
const EP8_T = buildMoveTable(40320, cubeFromEp8, ep8Of, true);
const EP4_T = buildMoveTable(24, cubeFromEp4, ep4Of, true);

// Phase-2 moves: all U/D powers plus the R/L/F/B half turns.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---- Pruning tables (BFS distances from solved) ----
function bfsPrune(size, moveTable, moves) {
  const dist = new Int8Array(size).fill(-1);
  dist[0] = 0;
  const queue = [0];
  let head = 0;
  while (head < queue.length) {
    const v = queue[head++];
    const d = dist[v];
    const base = v * 18;
    for (const m of moves) {
      const w = moveTable[base + m];
      if (dist[w] < 0) { dist[w] = d + 1; queue.push(w); }
    }
  }
  return dist;
}
const ALL18 = Array.from({ length: 18 }, (_, i) => i);
const TWIST_D = bfsPrune(2187, TWIST_M, ALL18);
const FLIP_D = bfsPrune(2048, FLIP_M, ALL18);
const SLICE_D = bfsPrune(495, SLICE_M, ALL18);
const CP_D = bfsPrune(40320, CP_T, P2);
const EP8_D = bfsPrune(40320, EP8_T, P2);
const EP4_D = bfsPrune(24, EP4_T, P2);

// ---- Pair pruning tables: exact joint distance for two coordinates, which
// always dominates each single table. Built once at startup (~2 s total). ----
function buildPair(sizeA, sizeB, tabA, tabB, moves) {
  const N = sizeA * sizeB;
  const dist = new Int8Array(N).fill(-1);
  dist[0] = 0;
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const v = queue[head++];
    const d = dist[v];
    const a = (v / sizeB) | 0, b = v % sizeB;
    const baseA = a * 18, baseB = b * 18;
    for (const m of moves) {
      const w = tabA[baseA + m] * sizeB + tabB[baseB + m];
      if (dist[w] < 0) { dist[w] = d + 1; queue[tail++] = w; }
    }
  }
  return dist;
}
const TF = buildPair(2187, 2048, TWIST_M, FLIP_M, ALL18);
const TS = buildPair(2187, 495, TWIST_M, SLICE_M, ALL18);
const FS = buildPair(2048, 495, FLIP_M, SLICE_M, ALL18);
const CPE4 = buildPair(40320, 24, CP_T, EP4_T, P2);
const E8E4 = buildPair(40320, 24, EP8_T, EP4_T, P2);

function p1Bound(tw, fl, sl) {
  const a = TF[tw * 2048 + fl], b = TS[tw * 495 + sl], c = FS[fl * 495 + sl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}
function p2Bound(cp, e8, e4) {
  let b = CP_D[cp];
  if (EP8_D[e8] > b) b = EP8_D[e8];
  if (EP4_D[e4] > b) b = EP4_D[e4];
  const x = CPE4[cp * 24 + e4];
  if (x > b) b = x;
  const y = E8E4[e8 * 24 + e4];
  if (y > b) b = y;
  return b;
}

// ---- MITM-6: every G1 state within 6 phase-2 moves of solved, with a
// shortest sequence from solved to it. 146,635 states. To solve a state, the
// stored sequence is inverted: it takes solved to the state, so its inverse
// takes the state to solved.
const MITM = (function buildMitm6() {
  const map = new Map();
  const key = (cp, e8, e4) => (cp * 40320 + e8) * 24 + e4;
  map.set(0, []);
  let frontier = [{ cp: 0, e8: 0, e4: 0, seq: [], lastFace: -1 }];
  for (let depth = 0; depth < 6; depth++) {
    const next = [];
    for (const st of frontier) {
      for (const m of P2) {
        const f = faceOf(m);
        if (f === st.lastFace) continue;
        if (OPP[f] === st.lastFace && f < st.lastFace) continue;
        const ncp = CP_T[st.cp * 18 + m], ne8 = EP8_T[st.e8 * 18 + m], ne4 = EP4_T[st.e4 * 18 + m];
        const k = key(ncp, ne8, ne4);
        if (!map.has(k)) {
          const seq = st.seq.concat(m);
          map.set(k, seq);
          next.push({ cp: ncp, e8: ne8, e4: ne4, seq, lastFace: f });
        }
      }
    }
    frontier = next;
  }
  return { map, key };
})();

// ---- Phase-2 IDA* over (cp, e8, e4); returns a move list or null.
// (cp, e8, e4) are genuine coordinates inside G1, where phase-2 moves stay.
function phase2Search(cp, e8, e4, maxDepth, budget) {
  const bound0 = p2Bound(cp, e8, e4);
  for (let limit = bound0; limit <= maxDepth; limit++) {
    const res = p2dfs(cp, e8, e4, 0, limit, [], -1, budget);
    if (res) return res;
    if (budget.n >= budget.limit) return null;
  }
  return null;
}
function p2dfs(cp, e8, e4, depth, limit, path, lastFace, budget) {
  if (budget.n++ >= budget.limit) return null;
  const b = p2Bound(cp, e8, e4);
  if (b === 0) return path.slice();
  if (depth + b > limit) return null;
  const rem = limit - depth;
  // MITM leaf: exact finish when the remaining depth is 6 or less.
  if (rem <= 6 && rem >= b) {
    const seq = MITM.map.get(MITM.key(cp, e8, e4));
    if (seq && seq.length <= rem) return path.concat(invertMoves(seq));
  }
  for (const m of P2) {
    const f = faceOf(m);
    if (f === lastFace) continue;
    if (OPP[f] === lastFace && f < lastFace) continue;
    path.push(m);
    const r = p2dfs(CP_T[cp * 18 + m], EP8_T[e8 * 18 + m], EP4_T[e4 * 18 + m], depth + 1, limit, path, f, budget);
    path.pop();
    if (r) return r;
    if (budget.n >= budget.limit) return null;
  }
  return null;
}

// ---- Phase-1 enumeration that COLLECTS G1 states instead of finishing them
// inline. Twist, flip, slice and corner permutation are genuine coordinates,
// so they are carried incrementally; the edge coordinates (ep8, ep4) are NOT
// coordinates outside G1 (a move can swap an edge between the slice and the
// other slots), so they are read off a cloned cube at each G1 state instead.
// `out` receives { path, cp, e8, e4, bound }.
// Returns true when enumeration should stop (budget spent or enough states).
function p1Collect(tw, fl, sl, cp, depth, d1, path, lastFace, cube, budget, out, maxStates) {
  if (budget.n++ >= budget.limit) return true;
  const b = p1Bound(tw, fl, sl);
  if (b === 0) {
    if (depth === d1) {
      const g = cloneCube(cube);
      applyMoves(g, path);
      const e8 = ep8Of(g), e4 = ep4Of(g);
      out.push({ path: path.slice(), cp, e8, e4, bound: p2Bound(cp, e8, e4) });
      return out.length >= maxStates || budget.n >= budget.limit;
    }
    return false; // reached G1 early: not a length-d1 state, keep going is wrong; stop this branch
  }
  if (depth + b > d1) return false;
  for (let m = 0; m < 18; m++) {
    const f = faceOf(m);
    if (f === lastFace) continue;
    if (OPP[f] === lastFace && f < lastFace) continue;
    path.push(m);
    const stop = p1Collect(TWIST_M[tw * 18 + m], FLIP_M[fl * 18 + m], SLICE_M[sl * 18 + m], CP_T[cp * 18 + m], depth + 1, d1, path, f, cube, budget, out, maxStates);
    path.pop();
    if (stop) return true;
    if (budget.n >= budget.limit) return true;
  }
  return false;
}

// ---- Combined two-phase search for one cube view.
// For each phase-1 depth d1, collect up to maxAttempts G1 states, try them
// best phase-2 bound first, and keep only totals shorter than the best so far.
function twoPhase(cube, budget, maxTotalCap) {
  const tw0 = twistOf(cube), fl0 = flipOf(cube), sl0 = sliceOf(cube);
  const cp0 = cpOf(cube);
  const lower = p1Bound(tw0, fl0, sl0);
  const maxAttempts = 16000;
  let best = null;
  for (let d1 = lower; d1 <= 13; d1++) {
    if (best && d1 >= best.len) break;
    if (budget.n >= budget.limit) break;
    const cap0 = (best ? best.len - 1 : maxTotalCap) - d1;
    if (cap0 < 0) continue;
    const states = [];
    p1Collect(tw0, fl0, sl0, cp0, 0, d1, [], -1, cube, budget, states, maxAttempts);
    if (states.length === 0) continue;
    // Best-first: states whose phase-2 finish is provably short go first, so
    // a good total is found early and the cap tightens for the rest.
    states.sort((a, b) => a.bound - b.bound);
    for (const st of states) {
      if (budget.n >= budget.limit) break;
      const liveCap = (best ? best.len - 1 : maxTotalCap) - d1;
      if (liveCap < 0) break;
      if (st.bound > liveCap) continue;
      const s2 = phase2Search(st.cp, st.e8, st.e4, liveCap, budget);
      if (s2) {
        const total = d1 + s2.length;
        if (!best || total < best.len) best = { moves: st.path.concat(s2), len: total };
      }
    }
  }
  return best;
}

// ---- Fallback: first phase-1 sequence at minimal depth, then phase 2.
// Used when the combined search runs out of budget; almost always succeeds.
function p1First(tw, fl, sl, depth, limit, path, lastFace, budget) {
  if (budget.n++ >= budget.limit) return null;
  const b = p1Bound(tw, fl, sl);
  if (b === 0) return path.slice();
  if (depth + b > limit) return null;
  for (let m = 0; m < 18; m++) {
    const f = faceOf(m);
    if (f === lastFace) continue;
    if (OPP[f] === lastFace && f < lastFace) continue;
    path.push(m);
    const r = p1First(TWIST_M[tw * 18 + m], FLIP_M[fl * 18 + m], SLICE_M[sl * 18 + m], depth + 1, limit, path, f, budget);
    path.pop();
    if (r) return r;
    if (budget.n >= budget.limit) return null;
  }
  return null;
}
function twoPhaseFallback(cube, budget) {
  const tw0 = twistOf(cube), fl0 = flipOf(cube), sl0 = sliceOf(cube);
  const lower = p1Bound(tw0, fl0, sl0);
  for (let d1 = lower; d1 <= lower + 4; d1++) {
    const seq = p1First(tw0, fl0, sl0, 0, d1, [], -1, budget);
    if (!seq) continue;
    const g = cloneCube(cube);
    applyMoves(g, seq);
    const b2 = p2Bound(cpOf(g), ep8Of(g), ep4Of(g));
    for (let cap = b2; cap <= 13; cap++) {
      const s2 = phase2Search(cpOf(g), ep8Of(g), ep4Of(g), cap, budget);
      if (s2) return { moves: seq.concat(s2), len: seq.length + s2.length };
      if (budget.n >= budget.limit) return null;
    }
  }
  return null;
}

// ---- Views: 3 axes x original/inverse. A view rotates the cube so another
// axis becomes UD (or solves the inverse cube); a solution found in a view is
// mapped back by relabelling its faces (and inverting, for inverse views).
const VIEW_ROTS = ['id', 'fwd', 'right'];
function viewCube(cube, rot, inv) {
  let c = rot === 'id' ? cloneCube(cube) : rotateCube(cube, rot);
  if (inv) c = invertCube(c);
  return c;
}
function mapSolutionBack(moves, rot, inv) {
  let out = moves;
  if (inv) out = invertMoves(out);
  if (rot !== 'id') {
    const fm = rotationFaceMap(rot); // fm[origFace] = face the rotation sends it to
    const invMap = new Array(6);
    for (let i = 0; i < 6; i++) invMap[fm[i]] = i;
    out = out.map((m) => invMap[faceOf(m)] * 3 + (m % 3));
  }
  return out;
}

// ---- Solve one cube: try the views in order, keep the shortest solution.
// The cube's budget slice is split by what is left among the views not yet
// tried, so a view that finishes fast hands its share to the next ones.
// Returns { moves, len } or null.
function solveCube(cube, budget, stopEarlyLen) {
  let best = null;
  // Two views only: the original cube and its inverse. (The Dec 1 v2 entry
  // tested the fwd/right axis views and they found nothing the first two
  // views missed within budget, while halving each view's share.)
  const views = [['id', false], ['id', true]];
  for (let vi = 0; vi < views.length; vi++) {
    if (budget.n >= budget.limit) break;
    const [rot, inv] = views[vi];
    const remaining = views.length - vi;
    const savedLimit = budget.limit;
    budget.limit = Math.min(savedLimit, budget.n + Math.ceil((savedLimit - budget.n) / remaining));
    const vc = viewCube(cube, rot, inv);
    let res = twoPhase(vc, budget, 22);
    if (!res && budget.n < budget.limit) res = twoPhaseFallback(vc, budget);
    budget.limit = savedLimit;
    if (res) {
      const mapped = mapSolutionBack(res.moves, rot, inv);
      if (!best || mapped.length < best.len) {
        best = { moves: mapped, len: mapped.length };
        if (best.len <= stopEarlyLen) return best;
      }
    }
  }
  return best;
}

// ---- Driver: one shared node budget across the whole set, re-split per cube
// by what is left, so easy cubes fund the hard ones. A 16-move solution is
// already at or under par for any 16-18 scramble, so it ends that cube early.
const TOTAL_NODES = 200000000;
const IDS = ['i001', 'i002', 'i003', 'i004', 'i005', 'i006', 'i007', 'i008', 'i009', 'i010'];

function main() {
  const budget = { n: 0, limit: TOTAL_NODES };
  for (let ci = 0; ci < IDS.length; ci++) {
    const id = IDS[ci];
    const cube = faceletsToCube(fs.readFileSync(path.join('/input', id, 'cube.txt'), 'utf8').trim());
    const remaining = IDS.length - ci;
    const savedLimit = budget.limit;
    budget.limit = Math.min(savedLimit, budget.n + Math.ceil((savedLimit - budget.n) / remaining));
    let res = solveCube(cube, budget, 16);
    if (!res && budget.n < budget.limit) {
      // Last resort within the slice: a plain first-G1 + phase-2 finish.
      res = twoPhaseFallback(cube, budget);
    }
    budget.limit = savedLimit;
    if (!res) throw new Error('no solution for ' + id);
    const outDir = path.join('/output', id);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'solution.txt'), res.moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

main();
