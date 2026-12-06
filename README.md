# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/yuzzally/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/yuzzally/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

Two-phase Kociemba-style solver for the make.fun `rubiks-cube-solver-01-run-20261206` bounty: one program answers all 10 scrambled cubes of a set, as short as it can in the half-turn metric, inside one shared node budget.

## How it works

- **Cubie model** with Kociemba coordinates (twist, flip, slice; corner/edge permutations).
- **Phase 1** reaches the subgroup G1 (all pieces oriented, slice edges in the slice) guided by BFS pruning tables, including **combined pair tables** (twist+flip, twist+slice, flip+slice) that give much tighter bounds than single-coordinate tables.
- **Phase 2** finishes inside G1 with its own pruning tables (including pair tables) and a **MITM-6 map** (146,635 states) that turns any phase-2 finish of 6 moves or less into an exact lookup.
- **Best-first attempts**: G1 states found at one phase-1 depth are collected, ranked by their phase-2 lower bound, and tried best-first, so the cap tightens early.
- **Two views** (original cube and its inverse); the shorter solution wins.
- **One shared node budget** across the whole set, re-split by what is left, so easy cubes hand their unused budget to the hard ones.
- **Deterministic**: every limit is a node count, never wall-clock time, so two runs produce byte-identical output.

## Usage

```sh
node main.ts
```

Reads the 10 instances from `/input/i001..i010/cube.txt` and writes one `solution.txt` per instance (space-separated HTM moves) to `/output/<id>/`.

## Results (practice set)

| Instance | Moves |
|----------|-------|
| i001 | 19 |
| i002 | 20 |
| i003 | 20 |
| i004 | 20 |
| i005 | 19 |
| i006 | 20 |
| i007 | 20 |
| i008 | 19 |
| i009 | 19 |
| i010 | 16 |

**Practice score: 697,298** (house baseline 564,967). Verified on two fresh random sets as well: 729,244 and 790,397, all 30 solutions valid. Runtime ~32 s for all 10 cubes, well under the 60 s limit.

---

<sub>Entered on [make.fun](https://make.fun/?ref=fsk7668w&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
