// probe-nonogram: a nonogram solver by propagation + probing.
//
// State: each row is two BigInt masks - `fill` (bit x = cell filled) and
// `seen` (bit x = cell decided). Columns are read by gathering one bit per
// row. Lines are solved exactly with a forward/backward dynamic program
// over the clue blocks; probing tries one undecided cell both ways and
// keeps the value that does not contradict. Branching picks a cell in the
// most-constrained row and tries it filled, then empty.
//
// Deterministic: no clock, no randomness; work is bounded by a plain node
// counter, so two runs write identical bytes.
//
// Usage: node main.ts   (reads $MAKEFUN_INPUT_DIR, default /input,
// writes $MAKEFUN_OUTPUT_DIR, default /output)
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const IN_DIR = process.env.MAKEFUN_INPUT_DIR || '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const BIT = Array.from({ length: 128 }, (_, i) => 1n << BigInt(i));

// --- puzzle parsing -------------------------------------------------------
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [w, h] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    w, h,
    rows: lines.slice(1, 1 + h).map(clue),
    cols: lines.slice(1 + h, 1 + h + w).map(clue),
  };
}

// --- exact line solver ----------------------------------------------------
// known: Int8Array of -1 (unknown) / 0 / 1. Returns an Int8Array of the
// cells this line forces (-1 where still free), or null on contradiction.
// Forward/backward tables are reused module-level buffers (single-threaded,
// no re-entrancy); block fit is O(1) through a zero prefix sum, and the
// cells a block can cover come from a per-block coverage prefix.
const MAXL = 128;
const _fwd = new Uint8Array((MAXL + 1) * (MAXL + 1));
const _bwd = new Uint8Array((MAXL + 1) * (MAXL + 1));
const _zp = new Int16Array(MAXL + 1);
const _cov = new Int16Array((MAXL + 1) * (MAXL + 1));

function solveLine(n, clues, known) {
  const k = clues.length;
  const W = k + 1;
  const fwd = _fwd, bwd = _bwd;
  _zp[0] = 0;
  for (let i = 0; i < n; i++) _zp[i + 1] = _zp[i] + (known[i] === 0 ? 1 : 0);
  const fits = (s, len) => _zp[s + len] - _zp[s] === 0;
  fwd[0] = 1;
  for (let j = 1; j <= k; j++) fwd[j] = 0;
  for (let i = 1; i <= n; i++) {
    fwd[i * W] = (known[i - 1] !== 1 && fwd[(i - 1) * W]) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let v = (known[i - 1] !== 1) ? fwd[(i - 1) * W + j] : 0;
      const len = clues[j - 1];
      if (i >= len) {
        const s = i - len;
        if (fits(s, len)) {
          if (s === 0) { if (j === 1) v = 1; }
          else if (known[s - 1] !== 1 && fwd[(s - 1) * W + j - 1]) v = 1;
        }
      }
      fwd[i * W + j] = v;
    }
  }
  bwd[n * W] = 1;
  for (let j = 1; j <= k; j++) bwd[n * W + j] = 0;
  for (let i = n - 1; i >= 0; i--) {
    bwd[i * W] = (known[i] !== 1 && bwd[(i + 1) * W]) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let v = (known[i] !== 1) ? bwd[(i + 1) * W + j] : 0;
      // bwd[i][j] places the LAST j blocks; the first of them is clues[k-j].
      const len = clues[k - j];
      const e = i + len;
      if (e <= n && fits(i, len)) {
        if (e === n) { if (j === 1) v = 1; }
        else if (known[e] !== 1 && bwd[(e + 1) * W + j - 1]) v = 1;
      }
      bwd[i * W + j] = v;
    }
  }
  if (!fwd[n * W + k]) return null;
  // Valid starts of each block, as a coverage prefix per block:
  // _cov[j*S + s] counts valid starts of block j below s.
  const S = MAXL + 1;
  for (let j = 0; j < k; j++) {
    const len = clues[j];
    const base = j * S;
    _cov[base] = 0;
    for (let s = 0; s <= n - len; s++) {
      const e = s + len;
      let ok = fits(s, len) ? 1 : 0;
      if (ok) {
        const pre = s === 0 ? (j === 0 ? 1 : 0)
          : (known[s - 1] !== 1 && fwd[(s - 1) * W + j]);
        if (!pre) ok = 0;
      }
      if (ok) {
        const post = e === n ? (j === k - 1 ? 1 : 0)
          : (known[e] !== 1 && bwd[(e + 1) * W + k - j - 1]);
        if (!post) ok = 0;
      }
      _cov[base + s + 1] = _cov[base + s] + ok;
    }
    for (let s = n - len + 1; s <= n; s++) _cov[base + s + 1] = _cov[base + s];
  }
  const out = new Int8Array(n).fill(-1);
  for (let p = 0; p < n; p++) {
    let canFill = 0, canEmpty = 0;
    if (known[p] !== 1) {
      for (let j = 0; j <= k; j++) {
        if (fwd[p * W + j] && bwd[(p + 1) * W + k - j]) { canEmpty = 1; break; }
      }
    }
    if (known[p] !== 0) {
      for (let j = 0; j < k; j++) {
        const len = clues[j];
        const lo = p - len + 1 < 0 ? 0 : p - len + 1;
        const hi = p < n - len ? p : n - len;
        if (hi >= lo && _cov[j * S + hi + 1] - _cov[j * S + lo] > 0) { canFill = 1; break; }
      }
    }
    if (!canFill && !canEmpty) return null;
    if (canFill && !canEmpty) out[p] = 1;
    else if (canEmpty && !canFill) out[p] = 0;
  }
  return out;
}

// --- solver ---------------------------------------------------------------
class ProbeSolver {
  constructor(p) {
    this.w = p.w; this.h = p.h;
    this.rowClues = p.rows; this.colClues = p.cols;
    this.fill = new Array(p.h).fill(0n);   // per-row filled bits
    this.seen = new Array(p.h).fill(0n);   // per-row decided bits
    this.nodes = 0;
    // Big puzzles (60-70 a side) do not yield to probing at all - a probe
    // round costs seconds and fixes ~1 cell - so they get no probing and
    // only a token search budget, to fail fast instead of eating the wall.
    this.big = p.w * p.h > 2600;
    this.budget = this.big ? 300 : 2500;    // deterministic node budget
    this.line = new Int8Array(Math.max(p.w, p.h));
  }

  rowKnown(y) {
    const f = this.fill[y], s = this.seen[y];
    for (let x = 0; x < this.w; x++) {
      const bit = BIT[x];
      this.line[x] = (s & bit) ? ((f & bit) ? 1 : 0) : -1;
    }
    return this.line.subarray(0, this.w);
  }

  colKnown(x) {
    const bit = BIT[x];
    for (let y = 0; y < this.h; y++) {
      this.line[y] = (this.seen[y] & bit) ? ((this.fill[y] & bit) ? 1 : 0) : -1;
    }
    return this.line.subarray(0, this.h);
  }

  // Propagate to a fixed point, starting from the given dirty lines
  // (all lines when none are given). Returns false on contradiction.
  propagate(seedR, seedC) {
    const qR = [], qC = [];
    const inR = new Uint8Array(this.h), inC = new Uint8Array(this.w);
    const rows = seedR || [...Array(this.h).keys()];
    const cols = seedC || [...Array(this.w).keys()];
    for (const y of rows) { qR.push(y); inR[y] = 1; }
    for (const x of cols) { qC.push(x); inC[x] = 1; }
    while (qR.length || qC.length) {
      while (qR.length) {
        const y = qR.pop(); inR[y] = 0;
        const solved = solveLine(this.w, this.rowClues[y], this.rowKnown(y));
        if (solved === null) return false;
        for (let x = 0; x < this.w; x++) {
          if (solved[x] < 0) continue;
          const bit = BIT[x];
          if (!(this.seen[y] & bit)) {
            this.seen[y] |= bit;
            if (solved[x]) this.fill[y] |= bit;
            if (!inC[x]) { qC.push(x); inC[x] = 1; }
          }
        }
      }
      while (qC.length) {
        const x = qC.pop(); inC[x] = 0;
        const solved = solveLine(this.h, this.colClues[x], this.colKnown(x));
        if (solved === null) return false;
        const bit = BIT[x];
        for (let y = 0; y < this.h; y++) {
          if (solved[y] < 0) continue;
          if (!(this.seen[y] & bit)) {
            this.seen[y] |= bit;
            if (solved[y]) this.fill[y] |= bit;
            if (!inR[y]) { qR.push(y); inR[y] = 1; }
          }
        }
      }
    }
    return true;
  }

  decidedCount() {
    let n = 0;
    for (let y = 0; y < this.h; y++) {
      let s = this.seen[y];
      while (s) { s &= s - 1n; n++; }
    }
    return n;
  }

  // Try setting cell (y,x) to val and propagate; true if no contradiction.
  // State is restored afterwards.
  trial(y, x, val) {
    const savedFill = this.fill, savedSeen = this.seen;
    this.fill = savedFill.slice();
    this.seen = savedSeen.slice();
    this.seen[y] |= BIT[x];
    if (val) this.fill[y] |= BIT[x];
    const ok = this.propagate([y], [x]);
    this.fill = savedFill;
    this.seen = savedSeen;
    return ok;
  }

  // Probe the given cells: a value that contradicts forces the other one.
  // Returns the number of cells fixed, or -1 on contradiction.
  probeCells(cells) {
    let fixed = 0;
    for (const [y, x] of cells) {
      if (this.seen[y] & BIT[x]) continue;
      if (!this.trial(y, x, 1)) {
        this.seen[y] |= BIT[x];
        if (!this.propagate([y], [x])) return -1;
        fixed++;
      } else if (!this.trial(y, x, 0)) {
        this.seen[y] |= BIT[x];
        this.fill[y] |= BIT[x];
        if (!this.propagate([y], [x])) return -1;
        fixed++;
      }
    }
    return fixed;
  }

  // Full probing round over all undecided cells.
  probeAll() {
    const cells = [];
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        if (!(this.seen[y] & BIT[x])) cells.push([y, x]);
      }
    }
    return this.probeCells(cells);
  }

  // Undecided cells of the most-constrained row and column.
  constrainedCells() {
    const full = (1n << BigInt(this.w)) - 1n;
    let bestRow = -1, bestRowLeft = Infinity;
    let bestCol = -1, bestColLeft = Infinity;
    for (let y = 0; y < this.h; y++) {
      let u = full & ~this.seen[y], left = 0;
      while (u) { u &= u - 1n; left++; }
      if (left > 0 && left < bestRowLeft) { bestRowLeft = left; bestRow = y; }
    }
    for (let x = 0; x < this.w; x++) {
      let left = 0;
      for (let y = 0; y < this.h; y++) if (!(this.seen[y] & BIT[x])) left++;
      if (left > 0 && left < bestColLeft) { bestColLeft = left; bestCol = x; }
    }
    const cells = [];
    if (bestRow >= 0) {
      for (let x = 0; x < this.w; x++) {
        if (!(this.seen[bestRow] & BIT[x])) cells.push([bestRow, x]);
      }
    }
    if (bestCol >= 0) {
      for (let y = 0; y < this.h; y++) {
        if (!(this.seen[y] & BIT[bestCol])) cells.push([y, bestCol]);
      }
    }
    return cells;
  }

  // Pick the undecided cell in the row with the fewest undecided cells.
  pickCell() {
    const full = (1n << BigInt(this.w)) - 1n;
    let bestY = -1, bestLeft = Infinity, bestX = -1;
    for (let y = 0; y < this.h; y++) {
      let unknown = full & ~this.seen[y];
      let left = 0, u = unknown;
      while (u) { u &= u - 1n; left++; }
      if (left > 0 && left < bestLeft) {
        bestLeft = left; bestY = y; bestX = -1;
        for (let x = 0; x < this.w; x++) {
          if (unknown & BIT[x]) { bestX = x; break; }
        }
        if (left === 1) break;
      }
    }
    return [bestY, bestX];
  }

  // Depth-first probing. Returns true when solved. Full probing is dear,
  // so it runs only at the root and when few cells are left; deeper nodes
  // use cheap constrained probing only. Work is bounded by a node budget,
  // never by the clock, so two runs write identical bytes.
  search(seedR, seedC, depth) {
    depth = depth || 0;
    this.nodes++;
    if (this.nodes > this.budget) return false;
    if (!this.propagate(seedR, seedC)) return false;
    const total = this.w * this.h;
    if (this.decidedCount() === total) return true;
    if (!this.big) {
      for (;;) {
        if (this.decidedCount() === total) return true;
        const cells = this.constrainedCells();
        if (!cells.length) return true;
        const r = this.probeCells(cells);
        if (r < 0) return false;
        if (r === 0) break;
      }
    }
    if (this.decidedCount() === total) return true;
    if ((!this.big && depth === 0) || total - this.decidedCount() <= 700) {
      for (;;) {
        if (this.decidedCount() === total) return true;
        const r = this.probeAll();
        if (r < 0) return false;
        if (r === 0) break;
      }
    }
    if (this.decidedCount() === total) return true;
    const [y, x] = this.pickCell();
    if (y < 0) return false;
    const bit = BIT[x];
    for (const v of [1, 0]) {
      const savedFill = this.fill.slice();
      const savedSeen = this.seen.slice();
      this.seen[y] |= bit;
      if (v) this.fill[y] |= bit;
      if (this.search([y], [x], depth + 1)) return true;
      this.fill = savedFill;
      this.seen = savedSeen;
      if (this.nodes > this.budget) return false;
    }
    return false;
  }

  // Verify the finished grid against every clue.
  verify() {
    for (let y = 0; y < this.h; y++) {
      if (!matches(this.rowText(y), this.rowClues[y])) return false;
    }
    for (let x = 0; x < this.w; x++) {
      let col = '';
      for (let y = 0; y < this.h; y++) col += (this.fill[y] & BIT[x]) ? '#' : '.';
      if (!matches(col, this.colClues[x])) return false;
    }
    return true;
  }

  rowText(y) {
    let s = '';
    for (let x = 0; x < this.w; x++) s += (this.fill[y] & BIT[x]) ? '#' : '.';
    return s;
  }

  toText() {
    const rows = [];
    for (let y = 0; y < this.h; y++) rows.push(this.rowText(y));
    return rows.join('\n') + '\n';
  }
}

function matches(line, clues) {
  const blocks = [];
  let n = 0;
  for (const c of line) {
    if (c === '#') n++;
    else if (n) { blocks.push(n); n = 0; }
  }
  if (n) blocks.push(n);
  return blocks.length === clues.length && blocks.every((v, i) => v === clues[i]);
}

function solvePuzzle(p) {
  const s = new ProbeSolver(p);
  const ok = s.search();
  if (ok && !s.verify()) return { text: s.toText(), solved: false, nodes: s.nodes };
  return { text: s.toText(), solved: ok, nodes: s.nodes };
}

function main() {
  const ids = readdirSync(IN_DIR).filter((d) => /^i\d+$/.test(d)).sort();
  for (const id of ids) {
    const puzzle = parsePuzzle(readFileSync(join(IN_DIR, id, 'puzzle.txt'), 'utf8'));
    const { text } = solvePuzzle(puzzle);
    const dir = join(OUT_DIR, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'solution.txt'), text, 'utf8');
  }
}

main();
