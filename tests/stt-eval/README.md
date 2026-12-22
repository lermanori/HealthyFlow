# Apple and Whisper on the same speech

**No real recording has been scored yet.** `synthetic-results.json` is invented to
exercise the scoring. It says nothing about either engine, and the scorer answers
`insufficient evidence` for it.

```sh
node_modules/.bin/tsx tests/stt-eval/run.ts                 # invented sample
node_modules/.bin/tsx tests/stt-eval/run.ts path/to/run.json
```

## Collecting a run on an iPhone

1. With consent, record each line of `clips.json` once, reading naturally. Add clips
   until there are at least 30 with Hebrew speech, some with street noise. Keep the
   recordings and results out of Git.
2. Play the same recordings to the phone, from the same distance and volume, for each engine:
   - Apple: the ordinary build.
   - Whisper: `sh scripts/build-whisper-test.sh project`, open
     `ios/App-WhisperTest/App.xcodeproj` and run on the phone. It replaces the
     ordinary app and keeps its data. Download small, later base, in Settings.
3. Turn on airplane mode after the models are installed, and leave it on. Speak must
   still produce text and keep the draft; finding tasks waits for a connection.
4. Per clip, note the final text, `finalMs` from the tap on stop to the final text (use a
   screen recording for both engines), and whether it was the first dictation after launch.
5. Memory: the highest value in Xcode's memory gauge. Storage: app size in iPhone Settings
   before and after the model. Battery: percent used by one full pass, unplugged, from a
   similar charge. Note heating.
6. Repeat on a weaker iPhone before any wider pilot.

A run has one entry per clip and engine. Leave unmeasured values null; do not guess.

## Decision

Whisper continues only when Hebrew names and deadlines have at least 20% fewer errors than
Apple, spoken corrections do not get worse, silence invents no extra text, and 95% of warm
dictations finish within two seconds. Otherwise Apple stays the default. To compare the
resulting tasks as well, extract each transcript and score it with `../capture-eval`.
