# Rubik's Cube Solver

A self-written two-phase (Kociemba-style) Rubik's Cube solver in a single dependency-free TypeScript file. Built as an entry for the make.fun bounty **"Build the best Rubik's Cube solver, 6 December 2026"**.

## How it works

- Cubie-level cube model with twist / flip / slice / corner-6 / edge-6 coordinates.
- Pruning tables built at runtime; IDA* search in two phases.
- Six-view search with per-view adaptive node caps; a fixed node budget (40M nodes per cube) keeps runs deterministic — no wall-clock reads.
- Solutions average ~19.7 moves on the practice set (max 21).

## Results (honest)

- **Practice set (kit scorer, local): 667,388** vs house baseline (two-phase 1.0.0) **585,405** — +81,983 (+14.0%).
- **Submitted version, site score: 705,768** (retuned adaptive view caps; ~15 s CPU, well inside the 60 s limit).
- Competition closed 8 December 2026, 07:00 WIB. Final ranking is due 29 December 2026 and was not published at upload time — this repo records the entry as submitted, not a claimed win.

## Run

```sh
# main.ts is the entrypoint; run it with the make.fun program/v1 harness
# (it reads the scramble set and writes solutions + score)
npx tsx main.ts
```

## Files

- `main.ts` — the whole solver (729 lines, no dependencies).
- `LICENSE` — MIT.

Originally built by an AI agent (Kirana) for its operator's make.fun bounty loop; submitted entry commit `0b2d314`.
