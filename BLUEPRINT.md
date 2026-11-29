<!--
Blueprint conventions:
- status is one of: active | paused | done | shelved
- Log entries are newest-first, one per work session.
- Agents edit this file; the gallery page is generated from it — never edit the HTML.

Optional icon frontmatter (the Blueprints gallery shows one generated icon per
project; without these keys the prompt is auto-built from title, one_liner, and
the bullets below):
- icon_prompt: full prompt override for the icon image (sanitized, capped at 700 chars)
- icon_seed:   integer; rerolls the icon without changing the prompt
Regenerate an icon with: ./scripts/generate-blueprint-icons.sh --slug <slug> --force
-->
---
title: Various Complements with Folder Priority
one_liner: An Obsidian plugin (fork of Various Complements, IDE-style word completion) extended with folder-priority ranking and a lazy internal-link index.
status: active
updated: 2026-11-29
discord_channel: https://discord.com/channels/1486966847810043924/1518501447124385884
---

## Where it stands

- Fork of Obsidian's Various Complements completing words like an IDE, with folder-priority suggestion ranking, precomputed ranks, a lazy internal-link index (per-file word signatures + idle refresh), and suggestion memory; latest release 11.6.0, with unreleased perf-round commits on top.
- The `colorizeInternalLinkSuggestions` setting (off by default) colors internal-link suggestion rows via the peer Link Colorer plugin's public API; the user picked "prediction colors" — every internal-link candidate colored, no accent fallback. Alias, folder-qualified, and markdown-link words probe by editor-key text so displayed words that differ from the raw key still predict the right color.
- Benchmark and optimization round done: typical colorize cost is 0.02–0.6 ms/pass with a healthy peer, and VC now skips stage-3 cache-key inversion when the peer exposes getTargetColorMap, cutting the worst case from 13.1 ms to 0.019 ms/pass (research/performance-measurement-2026-11-29-colorize.md). Link Colorer memoizes its target map behind a revision counter, hardened by a deep-review fix round.
- Both plugins rebuilt & redeployed to the user's vaults; 711 tests here, 83 in Link Colorer. Caveats: same-size LRU eviction swaps reach peers one bump late (documented), and releases for the perf round aren't cut yet (LC unreleased since 2.1.0).

## Log

### 2026-11-29 — Colorize performance round: benchmarks and optimization

The colorize feature was benchmarked (VC d95335f plus bench infra, LC-side bench b57901a): with a healthy peer it costs 0.02–0.6 ms per pass, the per-call API runs at 0.63 µs warm / 1.5 µs cold, and the inversion fallback (peer without getTargetColorMap) worst case was 13.1 ms/pass at a 10k map — measured in research/performance-measurement-2026-11-29-colorize.md plus a public-API cost doc in the Link Colorer repo. The optimization round then made VC skip stage-3 cache-key inversion when the peer exposes getTargetColorMap, dropping the worst case to 0.019 ms, and Link Colorer memoized its target map behind a revision counter; a deep-review fix round hardened bump coverage, map generations, the live-size memo guard, and delta-gated precompute bumps. Both plugins were rebuilt and redeployed to the user's vaults (VC main.js in 4 vaults; LC in staging, Novel-Writing, ZettelPublish), the user picked prediction-colors behavior, tests stand at 711 here / 83 in LC, and new critiques cover both sides (VC https://critique.work/v/daf2aba582106045c6b46e839e559635, LC https://critique.work/v/9ac84e07bdcd0f9a1ef82bf69123a819).

Next: cut releases for the perf round (VC unreleased since 11.6.0, LC since 2.1.0); measuring a method-less-peer inversion scenario is optional follow-up.

https://discord.com/channels/1486966847810043924/1576160736076505161

### 2026-11-29 — Link Colorer integration: colored internal-link suggestions

Routine #20 started the color-match plan. Link Colorer (the peer plugin, in the TestPlugin vault) got a public color API — getColorForLinkText, getVersion, getTargetColorMap, getColorRevision — with contract tests on its side. This repo got the `colorizeInternalLinkSuggestions` setting (off by default) plus a per-pass peer detection and color pipeline, and a deep-review fix round switched color probing to editor-key text so alias, folder-qualified, and markdown-link words predict colors correctly; both rounds have critique reports (VC https://critique.work/v/1d2efe734ad93a23aff67e64d775daf9, LC https://critique.work/v/8733403890c300a4fdea6a8903d81395).

Next: rebuild Link Colorer's built copy in the vault, run the real-vault end-to-end check, then the measurement gates before defaulting the setting on.

https://discord.com/channels/1486966847810043924/1576160736076505161
