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
- The `colorizeInternalLinkSuggestions` setting (off by default) colors internal-link suggestion rows via the peer Link Colorer plugin's public API; the user picked "prediction colors" — every internal-link candidate colored, no accent fallback. Alias, folder-qualified, and markdown-link words probe by editor-key text so displayed words that differ from the raw key still predict the right color. A new "Color source" dropdown (`colorizeInternalLinkSuggestionsSource`) supports an A/B render-cost test: `any` (default — LC predicts a color for every unpinned candidate) vs `cachedOnly` (colors only links already pinned this session; unpinned rows keep default styling).
- Benchmark and optimization round done: typical colorize cost is 0.02–0.6 ms/pass with a healthy peer, and VC now skips stage-3 cache-key inversion when the peer exposes getTargetColorMap, cutting the worst case from 13.1 ms to 0.019 ms/pass (research/performance-measurement-2026-11-29-colorize.md). Link Colorer memoizes its target map behind a revision counter, hardened by a deep-review fix round. In the A/B, `cachedOnly` measures as the cheapest colored mode (§7 of the same doc): 0.018 ms/pass at the 50-word gate sample, flat ~0.35–0.4 µs/word, unaffected by a 10k-entry peer cache — its resolver reads only the memoized target map in place, skipping the exact-probe API and any inversion.
- Both plugins rebuilt & redeployed; the latest VC build is in all four vaults (Novel-Writing, ZettelPublish, Journal, TestPlugin), hash-verified, pending an Obsidian reload to load it. 722 tests here, 83 in Link Colorer. Caveats: same-size LRU eviction swaps reach peers one bump late (documented), the bench test file has grown to 771 lines (over the 500-line cap, continuing a pre-existing pattern), and the colorize bench mocks the peer, so its absolute numbers are lower bounds for the real Link Colorer. Releases for the perf round still aren't cut (VC unreleased since 11.6.0, LC since 2.1.0).

## Log

### 2026-11-29 — Colorize performance round: benchmarks and optimization

The colorize feature was benchmarked (VC d95335f plus bench infra, LC-side bench b57901a): with a healthy peer it costs 0.02–0.6 ms per pass, the per-call API runs at 0.63 µs warm / 1.5 µs cold, and the inversion fallback (peer without getTargetColorMap) worst case was 13.1 ms/pass at a 10k map — measured in research/performance-measurement-2026-11-29-colorize.md plus a public-API cost doc in the Link Colorer repo. The optimization round then made VC skip stage-3 cache-key inversion when the peer exposes getTargetColorMap, dropping the worst case to 0.019 ms, and Link Colorer memoized its target map behind a revision counter; a deep-review fix round hardened bump coverage, map generations, the live-size memo guard, and delta-gated precompute bumps. Both plugins were rebuilt and redeployed to the user's vaults (VC main.js in 4 vaults; LC in staging, Novel-Writing, ZettelPublish), the user picked prediction-colors behavior, tests stand at 711 here / 83 in LC, and new critiques cover both sides (VC https://critique.work/v/daf2aba582106045c6b46e839e559635, LC https://critique.work/v/9ac84e07bdcd0f9a1ef82bf69123a819).

Next: cut releases for the perf round (VC unreleased since 11.6.0, LC since 2.1.0); measuring a method-less-peer inversion scenario is optional follow-up.

Follow-up round on the same day, for the user's A/B test of popup render cost: a new "Color source" dropdown (`colorizeInternalLinkSuggestionsSource`) offers `any` (default — LC predicts a color for any unpinned text) or `cachedOnly`, which colors ONLY links already pinned this session, with unpinned rows keeping default styling. The `cachedOnly` resolver uses only the memoized getTargetColorMap probed in place — it skips the exact-probe API and the inversion path entirely — and measures as the cheapest colored mode: 0.018 ms per 50-word pass, flat ~0.35–0.4 µs/word, unaffected by a 10k-entry peer cache (§7 of the same research doc). Probe primitives moved byte-identical into internal-link-suggestion-colors-probe.ts; 722 tests are green; an analytic review passed all areas (deep review skipped per its recommendation, https://critique.work/v/5050c7e0f85115ab9882c406f086508d). The build was redeployed and hash-verified in all four vaults (Novel-Writing, ZettelPublish, Journal, TestPlugin), pending an Obsidian reload to load it. Caveats: the test file reached 771 lines (over the 500-line cap, continuing a pre-existing pattern), `cachedOnly` also matches display-text fallback keys (needed for aliases and phantoms), and the bench mocks the peer, so absolute numbers are lower bounds for the real Link Colorer.

Next: reload Obsidian in the four vaults to load the new build, then cut releases for the perf round (VC unreleased since 11.6.0, LC since 2.1.0).

https://discord.com/channels/1486966847810043924/1576160736076505161

### 2026-11-29 — Link Colorer integration: colored internal-link suggestions

Routine #20 started the color-match plan. Link Colorer (the peer plugin, in the TestPlugin vault) got a public color API — getColorForLinkText, getVersion, getTargetColorMap, getColorRevision — with contract tests on its side. This repo got the `colorizeInternalLinkSuggestions` setting (off by default) plus a per-pass peer detection and color pipeline, and a deep-review fix round switched color probing to editor-key text so alias, folder-qualified, and markdown-link words predict colors correctly; both rounds have critique reports (VC https://critique.work/v/1d2efe734ad93a23aff67e64d775daf9, LC https://critique.work/v/8733403890c300a4fdea6a8903d81395).

Next: rebuild Link Colorer's built copy in the vault, run the real-vault end-to-end check, then the measurement gates before defaulting the setting on.

https://discord.com/channels/1486966847810043924/1576160736076505161
