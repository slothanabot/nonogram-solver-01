# probe-nonogram

[![make.fun](https://img.shields.io/badge/make.fun-nonogram--solver--01-blue)](https://make.fun)
[![Node](https://img.shields.io/badge/node-22-green)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A nonogram solver for the [make.fun](https://make.fun) `nonogram-solver-01` bounty.

## How it works

- **State:** each row is two `BigInt` masks — `fill` (bit = cell filled) and
  `seen` (bit = cell decided). Columns are read by gathering one bit per row.
- **Line solving:** every row and column is solved exactly with a
  forward/backward dynamic program over its clue blocks (block fit is O(1)
  via a zero prefix sum; the cells a block can cover come from a per-block
  coverage prefix). Lines propagate to a fixed point through a dirty-line
  queue.
- **Probing:** when propagation stalls, an undecided cell is tried both
  ways; a value that contradicts propagation forces the other one. Probing
  runs over the most-constrained row/column at every node, and over all
  undecided cells at the root and when few cells are left.
- **Branching:** a cell in the most-constrained row is tried filled, then
  empty, with depth-first backtracking.
- **Deterministic:** no clock, no randomness. Work is bounded by a plain
  node counter, so two runs write identical bytes. The finished grid is
  verified against every clue before it is written.

## Run

```sh
node main.ts
```

Reads puzzles from `$MAKEFUN_INPUT_DIR` (default `/input`) and writes
`/output/<id>/solution.txt` for each instance.

## Local grade (practice set)

- **6/10 solved** — 600,000 / 1,000,000 (all puzzles up to 50 a side solve;
  the 60–70 tier needs a stronger search than cell probing)
- **~3 s** for the whole set (budget 60 s), byte-identical across runs
