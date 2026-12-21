# Offline capture evaluation

All transcripts are synthetic. Assume Monday 2026-12-21 at noon local time.
Use dev.json for iteration. Keep held-out.json out of examples and tuning.
Run it explicitly after freezing the candidate. It is visible in Git and small,
so repeated inspection compromises its value as an independent check.

From the repository root with dependencies installed, run

```sh
node_modules/.bin/tsx --test src/lib/captureEval.test.ts
node_modules/.bin/tsx tests/capture-eval/run.ts dev
node_modules/.bin/tsx tests/capture-eval/run.ts held-out
```

The default literal baseline splits on periods and strips a trailing today
or tomorrow in English, Hebrew or German. It has no understanding of negation,
repairs or intent. On 11 development cases it matches 4 actions, adds 7 extras
and misses 5 (36.4% precision, 44.4% recall, 0/3 corrections). On 6 held-out
cases it matches 3, adds 3 and misses 2 (50% precision, 60% recall, 0/1 corrections).

Append a local JSON path after the split to score saved predictions instead.
Generate predictions from id and text only. Supply one row per case, for example

```json
{"id":"en-pair","actions":[{"title":"Call Maya","scheduledDate":"2026-12-22"},{"title":"Pay Dan","scheduledDate":null}]}
```

Wrap rows in an array. Use an empty actions array for intentional silence.
Exclude failed runs entirely. Missing rows, invalid dates and duplicate IDs fail evaluation.

An action matches once by normalized title (NFC, lowercase, collapsed whitespace)
and exact scheduledDate. Order is irrelevant. Wrong dates cause both a miss and
an extra. Precision divides total matches by proposals, recall by expected actions.
Correction accuracy counts flagged self-repairs whose final action set matches
exactly, including multiplicity. Undefined ratios are null. Failure details list
missing normalized [title, date] pairs and unexpected proposals.

This measures strict text agreement. Valid paraphrases may fail. No audio, speech
recognition, production model, start times, user edits or calendar writes are
evaluated. These tiny samples cannot establish release quality or language parity.
