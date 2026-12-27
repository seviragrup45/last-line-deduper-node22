[![make.fun](https://make.fun/badge/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133)
[![rank](https://make.fun/badge/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133/seviragrup45/last-line-deduper-node22/rank.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133/leaderboard)
[![reward](https://make.fun/badge/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133/seviragrup45/last-line-deduper-node22/reward.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133)

# last-line-deduper-node22

Fast byte-exact last-line deduplicator for Node.js 22 (`node main.ts`), using only `node:fs`.

## What it does

Given a UTF-8 file `<id>.in` in `/input` containing LF-terminated non-empty lines, writes `/output/<id>.out` keeping exactly one copy of each distinct line at its **last** occurrence, in the order of those last occurrences, byte-for-byte identical.

- Operates directly on raw bytes (`Buffer`), with zero UTF-8 decoding or string allocations.
- Splits lines strictly on LF (`0x0A`); preserves trailing spaces, tabs, BOMs, U+2028, U+2029, U+0085, VT, FF, and all other bytes verbatim.
- Walks the buffer backwards in a single pass, handling 1–3 byte lines with exact bitsets (32 B / 8 KiB / lazily allocated 2 MiB demand-paged) and 4–65,534 byte lines with a compact interleaved `Uint32Array` open-addressing hash table storing `(len << 16) | tag16` metadata and always verifying exact byte equality on candidate matches (with a separate exact fallback for lines ≥ 65,535 bytes).
- Uses hybrid backward LF scanning (inline loop for short lines, native `lastIndexOf` for long lines) and in-place compaction toward the end of the input buffer, writing the result in a single write sequence.

## How to run

```bash
node main.ts
```

With no arguments, it reads the single `<id>.in` file from `/input` and writes `/output/<id>.out` (creating `/output` if missing). For local testing, `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` (or `DEDUP_INPUT_DIR` / `DEDUP_OUTPUT_DIR`) can override the directories.
