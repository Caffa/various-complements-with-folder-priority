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

- Fork of Obsidian's Various Complements completing words like an IDE, with folder-priority suggestion ranking, precomputed ranks, a lazy internal-link index (per-file word signatures + idle refresh), and suggestion memory; latest release 11.5.0.
- New this milestone: a `colorizeInternalLinkSuggestions` setting (off by default) colors internal-link suggestion rows using the peer Link Colorer plugin's public API, via a getColorForLinkText → target color map → cache-key inversion fallback chain.
- Alias, folder-qualified, and markdown-link words probe colors by editor-key text derived from the path (`.md` stripped for wiki targets, kept for markdown ones), so displayed words that differ from the raw editor key still predict the right color.
- The feature has 15+6 new tests here plus contract tests in Link Colorer; remaining caveats: a predicted color on cache miss can mismatch the editor for ≤1 pass (cosmetic), measurement gates before a default-on switch haven't run, and Link Colorer's built copy in the real vault isn't rebuilt yet, so the real-vault end-to-end check is still pending.

## Log

### 2026-11-29 — Link Colorer integration: colored internal-link suggestions

Routine #20 started the color-match plan. Link Colorer (the peer plugin, in the TestPlugin vault) got a public color API — getColorForLinkText, getVersion, getTargetColorMap, getColorRevision — with contract tests on its side. This repo got the `colorizeInternalLinkSuggestions` setting (off by default) plus a per-pass peer detection and color pipeline, and a deep-review fix round switched color probing to editor-key text so alias, folder-qualified, and markdown-link words predict colors correctly; both rounds have critique reports (VC https://critique.work/v/1d2efe734ad93a23aff67e64d775daf9, LC https://critique.work/v/8733403890c300a4fdea6a8903d81395).

Next: rebuild Link Colorer's built copy in the vault, run the real-vault end-to-end check, then the measurement gates before defaulting the setting on.

https://discord.com/channels/1486966847810043924/1576160736076505161
