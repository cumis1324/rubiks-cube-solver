// main.ts -- Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
// Kociemba two-phase, written from the algorithm's concepts: a cubie model, the
// twist / flip / slice / corner / edge coordinates, pruning tables built at run
// time, and an iterative-deepening two-phase search. The search is budgeted by
// node counts, never by the clock, so repeated runs agree byte for byte.
// Node 22 runs this file as it is (plain JavaScript in a .ts file).
//
// v2 (re-entry): the same two-phase core is run on six views of each cube --
// three whole-cube relabelings (one per choice of phase-1 axis) times the cube
// and its inverse -- and the shortest solution found wins. Later views are
// searched against the best length already found, so they only pay for an
// improvement. Practice set (kit scorer): 705.768 vs the first entry's 667.388.
// Retune (post Gate 3): the six view calls no longer share one flat node
// cap; each call has its own budget (see VIEW_CAPS below), sized from where
// the winning improvements were actually found, so the same 705.768 costs
// roughly 40% less CPU and stays inside the grader's wall with headroom.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ helpers

function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];

// ------------------------------------------------------------------ cubies
// Corners 0..7: URF UFL ULB UBR DFR DLF DBL DRB.
// Edges 0..11: UR UF UL UB DR DF DL DB FR FL BL BR.
// A state is { cp, co, ep, eo }: piece at each position, and its orientation.

const FACES = 'URFDLB';
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
// Facelet indices (faces U R F D L B, nine each, row-major as seen from outside).
const FACELET_CORNER = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const FACELET_EDGE = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];

// The six clockwise quarter turns, as cubie tables. Each entry lists, for every
// position, which piece moves there and how its orientation changes. Derived
// from the face-turn geometry: a U turn cycles the four U corners and the four
// U edges, and so on for the other faces (no orientation change on U/D turns;
// R/F/L/B turns twist the corners they move and flip the edges they move).
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

function solved() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// dst = src with move mv applied (mv = { cp, co, ep, eo }).
function applyInto(src, mv, dst) {
  for (let i = 0; i < 8; i++) {
    dst.cp[i] = src.cp[mv.cp[i]];
    dst.co[i] = (src.co[mv.cp[i]] + mv.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    dst.ep[i] = src.ep[mv.ep[i]];
    dst.eo[i] = (src.eo[mv.ep[i]] + mv.eo[i]) % 2;
  }
}

// The move a then b, as one table: apply a, then b.
function composeMove(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// All 18 moves: move m = face * 3 + power, power 0 quarter, 1 half, 2 counter.
export const MOVE18 = [];
for (let f = 0; f < 6; f++) {
  const q = QUARTER[f];
  const h = composeMove(q, q);
  MOVE18.push(q, h, composeMove(h, q));
}

// A fresh state: `st` with move number m applied (exported for testing).
export function applyMove(st, m) {
  const out = solved();
  applyInto(st, MOVE18[m], out);
  return out;
}

export function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

export function toFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[FACELET_CORNER[i][(n + st.co[i]) % 3]] = CORNER_NAMES[st.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[FACELET_EDGE[i][(n + st.eo[i]) % 2]] = EDGE_NAMES[st.ep[i]][n];
  }
  return out.join('');
}

export function parseFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const st = solved();
  for (let i = 0; i < 8; i++) {
    let ori = -1;
    for (let k = 0; k < 3; k++) {
      const ch = s[FACELET_CORNER[i][k]];
      if (ch === 'U' || ch === 'D') { ori = k; break; }
    }
    if (ori < 0) return null;
    const c0 = s[FACELET_CORNER[i][ori]];
    const c1 = s[FACELET_CORNER[i][(ori + 1) % 3]];
    const c2 = s[FACELET_CORNER[i][(ori + 2) % 3]];
    const j = CORNER_NAMES.findIndex((n) => n[0] === c0 && n[1] === c1 && n[2] === c2);
    if (j < 0) return null;
    st.cp[i] = j;
    st.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[FACELET_EDGE[i][0]], b = s[FACELET_EDGE[i][1]];
    let j = EDGE_NAMES.findIndex((n) => n[0] === a && n[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_NAMES.findIndex((n) => n[0] === b && n[1] === a);
      o = 1;
    }
    if (j < 0) return null;
    st.ep[i] = j;
    st.eo[i] = o;
  }
  if (toFacelets(st) !== s) return null;
  return st;
}

// ------------------------------------------------------------------ coordinates
// twist: corner orientations as a base-3 number over co[0..6] (co[7] follows).
// flip: edge orientations as a base-2 number over eo[0..10] (eo[11] follows).
// Partial permutations: for a sorted list of pieces, the index is
// combRank * k! + permRank, where combRank ranks the chosen positions
// (colexicographic: sum of C(pos[i], i+1)) and permRank ranks their order
// (factorial number system over the remaining pieces).
//   slice: edges FR FL BL BR (8..11) among the 12 slots: 495 * 24 = 11880.
//     In phase 2 the slice edges sit on slots 8..11, so the combination is
//     always 494 and the coordinate is 494 * 24 + perm, perm in 0..23.
//   corner6: corners URF..DLF (0..5) among the 8 slots: 28 * 720 = 20160.
//   edge6: edges UR..DF (0..5) among the 12 slots: 924 * 720 in general,
//     but 20160 inside phase 2, where those edges sit on slots 0..7.
//   edge3a / edge3b: edges UR..UL (0..2) / UB..DF (3..5): 220 * 6 = 1320 each;
//     inside phase 2 their combination rank is under 56, so the pair fits a
//     336 x 336 merge table into edge6.

function twistOf(st) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + st.co[i];
  return v;
}
function flipOf(st) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + st.eo[i];
  return v;
}
function parityOf(st) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (st.cp[j] > st.cp[i]) s++;
  return s % 2;
}

function permRank(perm, pieces) {
  const k = pieces.length;
  const pos = [];
  const seq = [];
  for (let j = 0; j < perm.length; j++) {
    if (pieces.indexOf(perm[j]) >= 0) { pos.push(j); seq.push(perm[j]); }
  }
  let a = 0;
  for (let i = 0; i < k; i++) a += cnk(pos[i], i + 1);
  let b = 0;
  const rem = pieces.slice();
  for (let i = 0; i < k; i++) {
    const idx = rem.indexOf(seq[i]);
    b = b * (k - i) + idx;
    rem.splice(idx, 1);
  }
  return a * FACT[k] + b;
}

// Inverse of permRank: { pos, seq } for an index over `pieces` in `n` slots.
function permUnrank(index, pieces, n) {
  const k = pieces.length;
  const b = index % FACT[k];
  let a = (index / FACT[k]) | 0;
  const rem = pieces.slice();
  const seq = [];
  let bb = b;
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const idx = (bb / f) | 0;
    bb %= f;
    seq.push(rem[idx]);
    rem.splice(idx, 1);
  }
  const pos = new Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let p = i;
    while (cnk(p + 1, i + 1) <= a) p++;
    pos[i] = p;
    a -= cnk(p, i + 1);
  }
  return { pos, seq };
}

// Places `pieces` into permArr (position -> piece, -1 elsewhere) per index.
function setPermInto(permArr, pieces, index) {
  const { pos, seq } = permUnrank(index, pieces, permArr.length);
  for (let j = 0; j < permArr.length; j++) permArr[j] = -1;
  for (let i = 0; i < pos.length; i++) permArr[pos[i]] = seq[i];
}

function setTwist(st, v) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    st.co[i] = v % 3;
    parity += st.co[i];
    v = (v / 3) | 0;
  }
  st.co[7] = (3 - (parity % 3)) % 3;
}
function setFlip(st, v) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    st.eo[i] = v % 2;
    parity += st.eo[i];
    v = (v / 2) | 0;
  }
  st.eo[11] = parity % 2;
}

const SLICE_PIECES = [8, 9, 10, 11];
const CORNER6_PIECES = [0, 1, 2, 3, 4, 5];
const EDGE6_PIECES = [0, 1, 2, 3, 4, 5];
const EDGE3A_PIECES = [0, 1, 2];
const EDGE3B_PIECES = [3, 4, 5];

const sliceOf = (st) => permRank(st.ep, SLICE_PIECES);
const corner6Of = (st) => permRank(st.cp, CORNER6_PIECES);
const edge6Of = (st) => permRank(st.ep, EDGE6_PIECES);
const edge3aOf = (st) => permRank(st.ep, EDGE3A_PIECES);
const edge3bOf = (st) => permRank(st.ep, EDGE3B_PIECES);

// ------------------------------------------------------------------ tables
// Move tables: T[coord * 18 + m] = coord after move m.
// Pruning tables (BFS distances from solved, 255 = unreached):
//   pruneT[twist * 495 + sliceComb], pruneF[flip * 495 + sliceComb] (phase 1)
//   pruneC[(corner6 * 24 + slicePerm) * 2 + parity],
//   pruneE[(edge6 * 24 + slicePerm) * 2 + parity] (phase 2, MOVES2 only)

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_SLICE_PERM = 24;
const N_CORNER6 = 20160, N_EDGE6 = 20160, N_EDGE3 = 1320;

const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const IS_P2 = new Uint8Array(18);
for (const m of MOVES2) IS_P2[m] = 1;

const T = { ready: false };

function buildCoordMove(size, setFn, getFn) {
  const tab = new Int32Array(size * 18);
  const a = solved();
  const b = solved();
  for (let i = 0; i < size; i++) {
    setFn(a, i);
    for (let m = 0; m < 18; m++) {
      applyInto(a, MOVE18[m], b);
      tab[i * 18 + m] = getFn(b);
    }
  }
  return tab;
}

function bfsPrune(size, start, expand) {
  const table = new Uint8Array(size).fill(255);
  table[start] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0, done = 1;
  queue[tail++] = start;
  while (head < tail) {
    const idx = queue[head++];
    const d = table[idx] + 1;
    expand(idx, d, (nxt) => {
      if (table[nxt] === 255) {
        table[nxt] = d;
        queue[tail++] = nxt;
        done++;
      }
    });
  }
  return { table, done };
}

export function buildTables() {
  if (T.ready) return T;
  // Coordinate move tables.
  T.twist = buildCoordMove(N_TWIST, (s, i) => setTwist(s, i), twistOf);
  T.flip = buildCoordMove(N_FLIP, (s, i) => setFlip(s, i), flipOf);
  T.slice = buildCoordMove(11880, (s, i) => setPermInto(s.ep, SLICE_PIECES, i), sliceOf);
  T.corner6 = buildCoordMove(N_CORNER6, (s, i) => setPermInto(s.cp, CORNER6_PIECES, i), corner6Of);
  T.edge6 = buildCoordMove(N_EDGE6, (s, i) => setPermInto(s.ep, EDGE6_PIECES, i), edge6Of);
  T.edge3a = buildCoordMove(N_EDGE3, (s, i) => setPermInto(s.ep, EDGE3A_PIECES, i), edge3aOf);
  T.edge3b = buildCoordMove(N_EDGE3, (s, i) => setPermInto(s.ep, EDGE3B_PIECES, i), edge3bOf);
  // Slice-combination transitions for phase 1 (permutation part ignored: the
  // combination after a move depends only on the combination before it).
  T.sliceComb = new Int16Array(N_SLICE * 18);
  {
    const a = solved();
    const b = solved();
    for (let c = 0; c < N_SLICE; c++) {
      setPermInto(a.ep, SLICE_PIECES, c * 24);
      for (let m = 0; m < 18; m++) {
        applyInto(a, MOVE18[m], b);
        T.sliceComb[c * 18 + m] = ((sliceOf(b) / 24) | 0);
      }
    }
  }
  // Merge table: (edge3a, edge3b) inside phase 2 -> edge6, -1 on overlap.
  T.merge = new Int32Array(336 * 336);
  {
    const a = solved();
    const b = solved();
    for (let x = 0; x < 336; x++) {
      for (let y = 0; y < 336; y++) {
        setPermInto(a.ep, EDGE3A_PIECES, x);
        setPermInto(b.ep, EDGE3B_PIECES, y);
        let bad = false;
        for (let i = 0; i < 12; i++) {
          if (a.ep[i] !== -1) {
            if (b.ep[i] !== -1) { bad = true; break; }
            b.ep[i] = a.ep[i];
          }
        }
        T.merge[x * 336 + y] = bad ? -1 : edge6Of(b);
      }
    }
  }
  // Phase-1 pruning tables. The solved state sits at slice combination 494
  // (the slice edges on slots 8..11), so the BFS starts there, not at 0:
  // index = coord * 495 + 494 for the solved cube.
  const SOLVED_SLICE_COMB = 494;
  const pT = bfsPrune(N_TWIST * N_SLICE, SOLVED_SLICE_COMB, (idx, d, visit) => {
    const twist = (idx / N_SLICE) | 0;
    const slice = idx % N_SLICE;
    const tb = twist * 18, sb = slice * 18;
    for (let m = 0; m < 18; m++) visit(T.twist[tb + m] * N_SLICE + T.sliceComb[sb + m]);
  });
  const pF = bfsPrune(N_FLIP * N_SLICE, SOLVED_SLICE_COMB, (idx, d, visit) => {
    const flip = (idx / N_SLICE) | 0;
    const slice = idx % N_SLICE;
    const fb = flip * 18, sb = slice * 18;
    for (let m = 0; m < 18; m++) visit(T.flip[fb + m] * N_SLICE + T.sliceComb[sb + m]);
  });
  T.pruneT = pT.table; T.pruneTdone = pT.done;
  T.pruneF = pF.table; T.pruneFdone = pF.done;
  // Phase-2 pruning tables (MOVES2 only). Index (coord * 24 + slicePerm) * 2 + parity.
  const SLICE_BASE = 494 * 24; // slice coordinate of a phase-2 state with perm 0
  const pC = bfsPrune(N_CORNER6 * N_SLICE_PERM * 2, 0, (idx, d, visit) => {
    const parity = idx % 2;
    const rest = (idx / 2) | 0;
    const sperm = rest % N_SLICE_PERM;
    const c6 = (rest / N_SLICE_PERM) | 0;
    const sb = (SLICE_BASE + sperm) * 18;
    const cb = c6 * 18;
    for (let j = 0; j < 10; j++) {
      const m = MOVES2[j];
      const nsperm = T.slice[sb + m] % 24;
      const npar = parity ^ (m % 3 === 1 ? 0 : 1);
      visit((T.corner6[cb + m] * N_SLICE_PERM + nsperm) * 2 + npar);
    }
  });
  const pE = bfsPrune(N_EDGE6 * N_SLICE_PERM * 2, 0, (idx, d, visit) => {
    const parity = idx % 2;
    const rest = (idx / 2) | 0;
    const sperm = rest % N_SLICE_PERM;
    const e6 = (rest / N_SLICE_PERM) | 0;
    const sb = (SLICE_BASE + sperm) * 18;
    const eb = e6 * 18;
    for (let j = 0; j < 10; j++) {
      const m = MOVES2[j];
      const nsperm = T.slice[sb + m] % 24;
      const npar = parity ^ (m % 3 === 1 ? 0 : 1);
      visit((T.edge6[eb + m] * N_SLICE_PERM + nsperm) * 2 + npar);
    }
  });
  T.pruneC = pC.table; T.pruneCdone = pC.done;
  T.pruneE = pE.table; T.pruneEdone = pE.done;
  T.ready = true;
  return T;
}

export function dist1(flip, twist, sliceComb) {
  const a = T.pruneF[flip * N_SLICE + sliceComb];
  const b = T.pruneT[twist * N_SLICE + sliceComb];
  return a > b ? a : b;
}
export function dist2(e6, c6, sperm, parity) {
  const a = T.pruneE[(e6 * N_SLICE_PERM + sperm) * 2 + parity];
  const b = T.pruneC[(c6 * N_SLICE_PERM + sperm) * 2 + parity];
  return a > b ? a : b;
}
export { twistOf, flipOf, parityOf, sliceOf, corner6Of, edge6Of, edge3aOf, edge3bOf };
export { MOVES2, IS_P2 };

// ------------------------------------------------------------------ search
// solveCube: the shortest solution found within nodeCap search nodes, and
// strictly shorter than initBest when one is given. Phase 1 deepens
// d1 = 0, 1, 2, ...; at every phase-1 leaf inside the subgroup phase 2
// completes the cube with d2 from its lower bound up while the total stays
// under the best length found. Moves are tried in plain face order.
// Node counts only: fully deterministic.

// Set false to try moves in plain face order instead of best-first by the
// pruning distance after the move (dev tuning switch; final value fixed:
// plain face order measured slightly better than greedy ordering on the
// practice set, so ORDER_MOVES stays false).
const ORDER_MOVES = false;

export function solveCube(st0, nodeCap, firstOnly = false, initBest = 23) {
  buildTables();
  const flip0 = flipOf(st0);
  const twist0 = twistOf(st0);
  const slice0 = sliceOf(st0);
  const c6_0 = corner6Of(st0);
  const e3a0 = edge3aOf(st0);
  const e3b0 = edge3bOf(st0);
  const par0 = parityOf(st0);

  const path = new Int8Array(24);
  // Candidate lists are per depth: a deeper call must not clobber the list
  // its caller is still iterating over.
  const candD = new Int16Array(24 * 18);
  const candM = new Int8Array(24 * 18);
  let best = null;
  let bestLen = initBest;
  let spent = 0;
  let stop = false;
  // Dev stats (harmless extra fields; the driver ignores them).
  const stats = { p1: 0, p2: 0, leaves: 0, p2runs: 0, improvements: [] };

  const sortCand = (depth, k) => {
    const base = depth * 18;
    for (let i = 1; i < k; i++) {
      const d = candD[base + i], m = candM[base + i];
      let j = i - 1;
      while (j >= 0 && (candD[base + j] > d || (candD[base + j] === d && candM[base + j] > m))) {
        candD[base + j + 1] = candD[base + j]; candM[base + j + 1] = candM[base + j]; j--;
      }
      candD[base + j + 1] = d; candM[base + j + 1] = m;
    }
  };
  // After face `last`, the next face may not repeat it, and an opposite pair
  // runs only in the order U D, R L, F B (so UD is tried, DU never is).
  // last = 6 means no previous move: nothing is blocked.
  const faceBlocked = (f, last) => last < 6 && (f === last || (last >= 3 && f === last - 3));

  function phase2(depth, togo, e6, c6, sperm, parity, lastFace) {
    stats.p2++;
    if (++spent > nodeCap) { stop = true; return false; }
    if (togo === 0) return dist2(e6, c6, sperm, parity) === 0;
    if (dist2(e6, c6, sperm, parity) > togo) return false;
    let k = 0;
    const cbase = depth * 18;
    for (let j = 0; j < 10; j++) {
      const m = MOVES2[j];
      const f = (m / 3) | 0;
      if (faceBlocked(f, lastFace)) continue;
      if (ORDER_MOVES) {
        const nsperm = T.slice[(494 * 24 + sperm) * 18 + m] % 24;
        const npar = parity ^ (m % 3 === 1 ? 0 : 1);
        candD[cbase + k] = dist2(T.edge6[e6 * 18 + m], T.corner6[c6 * 18 + m], nsperm, npar);
      }
      candM[cbase + k] = m;
      k++;
    }
    if (ORDER_MOVES) sortCand(depth, k);
    for (let i = 0; i < k; i++) {
      const m = candM[cbase + i];
      path[depth] = m;
      const nsperm = T.slice[(494 * 24 + sperm) * 18 + m] % 24;
      if (phase2(depth + 1, togo - 1, T.edge6[e6 * 18 + m], T.corner6[c6 * 18 + m],
        nsperm, parity ^ (m % 3 === 1 ? 0 : 1), (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let c6 = c6_0, e3a = e3a0, e3b = e3b0, slice = slice0, parity = par0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      c6 = T.corner6[c6 * 18 + m];
      e3a = T.edge3a[e3a * 18 + m];
      e3b = T.edge3b[e3b * 18 + m];
      slice = T.slice[slice * 18 + m];
      parity ^= (m % 3 === 1 ? 0 : 1);
    }
    const e6 = T.merge[e3a * 336 + e3b];
    if (e6 < 0) return;
    const sperm = slice % 24;
    const lastFace = d1 === 0 ? 6 : ((path[d1 - 1] / 3) | 0);
    const d2min = dist2(e6, c6, sperm, parity);
    stats.leaves++;
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      stats.p2runs++;
      if (phase2(d1, d2, e6, c6, sperm, parity, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        stats.improvements.push([d1, d2, spent]);
        if (firstOnly) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  // Phase 1 tracks only (flip, twist, slice): the corner/edge coordinates and
  // parity are replayed from the path when a leaf starts phase 2, so tracking
  // them down the phase-1 tree would be wasted lookups.
  function phase1(depth, togo, flip, twist, slice, lastFace) {
    stats.p1++;
    if (++spent > nodeCap) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, (slice / 24) | 0) === 0 &&
        (depth === 0 || !IS_P2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, (slice / 24) | 0) > togo) return;
    let k = 0;
    const cbase = depth * 18;
    for (let f = 0; f < 6; f++) {
      if (faceBlocked(f, lastFace)) continue;
      for (let p = 0; p < 3; p++) {
        const m = f * 3 + p;
        if (ORDER_MOVES) {
          const ns = T.slice[slice * 18 + m];
          candD[cbase + k] = dist1(T.flip[flip * 18 + m], T.twist[twist * 18 + m], (ns / 24) | 0);
        }
        candM[cbase + k] = m;
        k++;
      }
    }
    if (ORDER_MOVES) sortCand(depth, k);
    for (let i = 0; i < k; i++) {
      const m = candM[cbase + i];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m],
        T.slice[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { moves: best, nodes: spent, stats };
}

// ------------------------------------------------------- views of the cube
// A whole-cube relabeling renames the faces by a rotation p of U R F D L B.
// The facelet permutation is derived from the corner/edge facelet tables
// above, so no hand-drawn rotation tables are needed: the facelet on face X
// of cubie position i lands on face p(X) of the position whose name is the
// renamed one, in the slot that face occupies there. Colors are renamed by
// the same p, so the relabeled string is again a legal cube string, and a
// solution found for it maps back by renaming its faces with p inverse.

const FACE_IDX = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };
// Identity; pitch about the R-L axis (U->F->D->B->U); roll about the F-B
// axis (U->R->D->L->U). One per choice of phase-1 axis.
const ROTS = [[0, 1, 2, 3, 4, 5], [2, 1, 3, 5, 4, 0], [1, 3, 2, 4, 0, 5]];

function relabelPerm(p) {
  const P = new Array(54);
  for (let f = 0; f < 6; f++) P[9 * f + 4] = 9 * p[f] + 4;
  for (let i = 0; i < 8; i++) {
    const img = CORNER_NAMES[i].split('').map((ch) => FACES[p[FACE_IDX[ch]]]).join('');
    const key = img.split('').sort().join('');
    const j = CORNER_NAMES.findIndex((n) => n.split('').sort().join('') === key);
    for (let n = 0; n < 3; n++) {
      const want = FACES[p[FACE_IDX[CORNER_NAMES[i][n]]]];
      P[FACELET_CORNER[i][n]] = FACELET_CORNER[j][CORNER_NAMES[j].indexOf(want)];
    }
  }
  for (let i = 0; i < 12; i++) {
    const img = EDGE_NAMES[i].split('').map((ch) => FACES[p[FACE_IDX[ch]]]).join('');
    const key = img.split('').sort().join('');
    const j = EDGE_NAMES.findIndex((n) => n.split('').sort().join('') === key);
    for (let n = 0; n < 2; n++) {
      const want = FACES[p[FACE_IDX[EDGE_NAMES[i][n]]]];
      P[FACELET_EDGE[i][n]] = FACELET_EDGE[j][EDGE_NAMES[j].indexOf(want)];
    }
  }
  return P;
}

const RELABELS = ROTS.map((p) => ({ p, perm: relabelPerm(p) }));

function relabelStr(s, view) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[view.perm[i]] = FACES[view.p[FACE_IDX[s[i]]]];
  return out.join('');
}

function mapMovesBack(moves, p) {
  const q = new Array(6);
  for (let f = 0; f < 6; f++) q[p[f]] = f;
  return moves.map((m) => q[(m / 3) | 0] * 3 + (m % 3));
}

// The move sequence that undoes `moves`: reversed, quarter turns swapped.
function invertSeq(moves) {
  return moves.slice().reverse().map((m) => ((m / 3) | 0) * 3 + [2, 1, 0][m % 3]);
}

// The inverse cubie state: solving it and inverting the solution solves the
// original state, along a different search trajectory.
function invState(st) {
  const o = solved();
  for (let i = 0; i < 8; i++) o.cp[st.cp[i]] = i;
  for (let i = 0; i < 8; i++) o.co[i] = (3 - st.co[o.cp[i]]) % 3;
  for (let i = 0; i < 12; i++) o.ep[st.ep[i]] = i;
  for (let i = 0; i < 12; i++) o.eo[i] = st.eo[o.ep[i]];
  return o;
}

// ------------------------------------------------------------------ driver

// Search budget per view call, in nodes (counted work, never the clock, so
// runs stay byte-identical). Retuned after the Gate 3 wall-time failure: a
// flat 8M cap on all six view calls burned ~27s of pure CPU on the practice
// set -- over the kit's ~20s safety guideline for the grader's 60s wall,
// where a timeout scores zero. Every view call exhausts its cap hunting
// for a one-move improvement, so CPU is proportional to the total cap.
// Measured on the practice set, the winning improvements landed at
// <=5.7M nodes in call 0, <=4.1M in call 1, at 7.5M in call 2 (kept at
// 8M: a flat cap under that loses a move and ~4.9k points), and <=1.1M
// in call 3; the third relabel axis (calls 4-5) never won, so it keeps a
// small 1M cap -- raised to 3M while a cube is still stuck at 20+ moves,
// where an extra axis is worth most. Worst case 31M nodes per cube
// (was 48M), for the same practice score of 705.768.
const VIEW_CAPS = [7000000, 6000000, 8000000, 4000000, 1000000, 1000000];

function viewCap(call, best) {
  if (call >= 4 && (!best || best.length >= 20)) return 3000000;
  return VIEW_CAPS[call];
}

function main() {
  buildTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const raw = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    let best = null;
    let viewCall = 0;
    for (const view of RELABELS) {
      if (best && best.length <= 16) break;
      const st = parseFacelets(relabelStr(raw, view));
      if (!st) throw new Error(`${id}/cube.txt names no cube`);
      const r = solveCube(st, viewCap(viewCall++, best), false, best ? best.length : 23);
      if (r.moves) {
        const mm = mapMovesBack(r.moves, view.p);
        if (!best || mm.length < best.length) best = mm;
      }
      if (best && best.length <= 16) break;
      const ri = solveCube(invState(st), viewCap(viewCall++, best), false, best ? best.length : 23);
      if (ri.moves) {
        const mm = mapMovesBack(invertSeq(ri.moves), view.p);
        if (!best || mm.length < best.length) best = mm;
      }
    }
    if (!best) {
      // No view found a solution inside its cap: fall back to a plain
      // first-solution search on the cube as given, then on its inverse.
      const st = parseFacelets(raw);
      const r = solveCube(st, 20000000, true);
      if (r.moves) best = r.moves;
      else {
        const ri = solveCube(invState(st), 20000000, true);
        best = ri.moves ? invertSeq(ri.moves) : [];
      }
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), best.map(moveName).join(' ') + '\n');
  }
}

if ((process.argv[1] || '').endsWith('main.ts')) main();
