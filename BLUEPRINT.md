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
updated: 2026-12-12
discord_channel: https://discord.com/channels/1486966847810043924/1518501447124385884
---

## Where it stands

- Fork of Obsidian's Various Complements completing words like an IDE, with folder-priority suggestion ranking, a tier-1 rank-stamp layer for the active file's outgoing links, a lazy internal-link index (per-file word signatures + idle refresh), and suggestion memory; latest release 11.6.0, with the rank-stamp work unreleased on top.
- The tier-1 rank-stamp layer keeps the active file's link targets freshly stamped: synchronous restamp on patch and file switch, a debounced +300 ms freshness restamp while editing, and idle-time annotate passes. A deep-correctness round fixed two stamp-divergence bugs (post-patch restamp seeing an empty delta so replaced word objects stayed unstamped; in-flight annotate passes overwriting fresh stamps with stale captured rankData) via forced restamps whose delta is previous state ∪ current snapshot, a completion re-alignment, and `demoteStaleStampKeys`; analytic + deep-correctness review gates passed. One known low-severity gap remains: aborted annotate passes skip the completion repair, so resurrected stamps survive until the affected file is patched/rebuilt.
- The `colorizeInternalLinkSuggestions` setting (off by default) colors internal-link suggestion rows through the Link Colorer plugin's public API with prediction colors; the resolution order now checks `getTargetColorMap` across all probes (pinned exact colors) before `getColorForLinkText` per probe, fixing the old order that made the exact-color stage dead code. A Color-source dropdown (`any` vs `cachedOnly`) supports an A/B render-cost test; costs are measured in research/performance-measurement-2026-11-29-colorize.md (0.02–0.6 ms/pass with a healthy peer, `cachedOnly` cheapest at ~0.018 ms).
- Latest build (11.6.0 with the rank-stamp and colorize fixes) is deployed to Novel-Writing, Journal, and ZettelPublish via sendToNovelVault.sh; releases still aren't cut (VC unreleased since 11.6.0, LC since 2.1.0). Tests stand at 765 passing.

## Rank-stamp architecture (tier-1 folder/link ranks)

- Purpose: word objects carry tier-1 rank stamps (`fileTier`, `lastLinkOffset`, `fileTierFrequency`) for targets in the active file's outgoing links; the tier comparator orders those candidates first, strictly by folder level (4cbd473..9f5bc02), with freshness maintained while writing.
- Restamp writers (no O(vault-size) work on the keystroke path; the debounced refresh is its only editing-time entry point):
  1. Synchronous restamp on file patch and file switch (6f345e8).
  2. Debounced +300 ms current-file rank freshness while editing (b79264f, `src/ui/active-file-rank-freshness.ts`).
  3. The index gate's `patchFiles` callback — forced, because patchFiles replaces word objects with fresh unstamped ones (35adb22).
  4. `refreshInternalLinkTokens` — forced full restamp (97bf5f8), making the stamp rewrite independent of clearWords' internal delta reset.
  5. Annotate-pass `runSlice` completion handler — forced restamp for the captured active path (97bf5f8).
- Delta state: the provider holds the previous per-file snapshot; a plain restamp is a no-op when the measured data didn't change. A forced restamp builds its delta as plain delta ∪ previous state keys ∪ current snapshot keys (force = previous state ∪ current snapshot), so removals demote instead of surviving and fresh objects get stamped. Cost: O(active file's outgoing links) plus one O(index-words) phantom scan, idle time only (35adb22, 1006edf).
- Completion repair: annotate slices capture rankData once at pass start; a freshness restamp landing mid-pass can be overwritten by later slices with the stale capture. On normal completion the handler runs a forced restamp plus `demoteStaleStampKeys` (new provider method, demotes any keys the stale rankData resurrected). A generation guard aborts slices when the user switches files mid-pass, so the repair only runs for normally completed passes.
- Open gap (low severity, pre-existing vintage of the stamp layer): aborted (superseded) passes never reach `done`, so the completion repair doesn't run and stamps the stale capture resurrected survive until the affected file is patched/rebuilt. Suggested follow-up: demote the captured rankData keys on the runSlice abort path.

## Log

### 2026-12-12 — Colorize resolution-order fix: pinned colors no longer preempted

Fixed the `colorizeInternalLinkSuggestions` resolution order in `createPeerColorResolver` (be61626, pushed to main): the old order checked `getColorForLinkText` before `getTargetColorMap`, and because `getColorForLinkText` predicts a color even on cache miss, its prediction always returned first and stage 2's exact pinned colors were dead code — a suggestion whose display text/basename matched a painted link could get the predicted color instead of the pinned one. The new order checks `getTargetColorMap` across all probes first, then `getColorForLinkText` per probe, then the unchanged cache-key inversion guard; latches, the `cachedOnly` resolver, and the pipeline entry points are untouched, and heading/block-ref targets (`[[Name#Section]]`) still key colors as name#section, which no probe matches, so those rows intentionally show the file-base color. Tests updated plus 3 added (765 passing, tsgo/prettier/esbuild clean), the build deployed to Novel-Writing, Journal, and ZettelPublish at 11.6.0, and this closes the consumer half of the two-plugin color mismatch — the provider half (Link Colorer conform-before-cache) landed the same day as a8ca4cc in the links-coloring repo.

Next: cut releases (VC unreleased since 11.6.0, LC since 2.1.0).

https://discord.com/channels/1486966847810043924/1580984242450464970

### 2026-12-07 — Rank-stamp divergence fixes after deep review

A deep correctness review of the tier-1 rank-stamp layer (commits 385849a..9cfb697) confirmed two bugs that made tier-1 stamps silently diverge: after a background patch, the follow-up restamp ran against an empty delta so freshly replaced word objects stayed unstamped until the next link edit or file switch, and in-flight annotate passes kept overwriting fresh stamps with their stale captured rankData indefinitely. Three fixes landed on main and are pushed — a forced full restamp after word-object replacement (35adb22), a stamp re-alignment when an annotate pass completes plus a new `demoteStaleStampKeys` provider method for keys the stale pass may have resurrected (97bf5f8, 1006edf) — with the forced-restamp delta now built as previous state ∪ current snapshot so removed links demote too. Analytic review passed and deep correctness approved: 758/758 tests, typecheck clean (critiques https://critique.work/v/9f824b43623c14cb5595759d6767923f and https://critique.work/v/d1589a2cab6c767062064390a8e60688; the 1006edf critique may still be pending). One known low-severity gap remains: aborted (superseded) annotate passes skip the completion repair, so resurrected stamps survive until the affected file is patched/rebuilt (pre-existing vintage).

Next: demote the captured rankData keys on the runSlice abort path.

https://discord.com/channels/1486966847810043924/1579376624942714890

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
