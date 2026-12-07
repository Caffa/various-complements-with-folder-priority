import {
  App,
  debounce,
  type Debouncer,
  Editor,
  type EditorPosition,
  EditorSuggest,
  type EditorSuggestContext,
  type EditorSuggestTriggerInfo,
  type EventRef,
  type KeymapEventHandler,
  type Modifier,
  normalizePath,
  Notice,
  Scope,
  TFile,
} from "obsidian";
import { AppHelper } from "../app-helper";
import type { LinkRankData } from "../model/LinkRank";
import type { InternalLinkWord, Word } from "../model/Word";
import { ColumnDelimiter } from "../option/ColumnDelimiter";
import { DescriptionOnSuggestion } from "../option/DescriptionOnSuggestion";
import { CurrentFileWordProvider } from "../provider/CurrentFileWordProvider";
import { CurrentVaultWordProvider } from "../provider/CurrentVaultWordProvider";
import { CustomDictionaryWordProvider } from "../provider/CustomDictionaryWordProvider";
import { FrontMatterWordProvider } from "../provider/FrontMatterWordProvider";
import { InternalLinkIndexGate } from "../provider/internal-link-index-gate";
import {
  buildInternalLinkSuggestionColors,
  suggestionRowColorStyleAttr,
} from "../provider/internal-link-suggestion-colors";
import {
  collectFileWordsParts,
  type CollectFileWordsPartsOption,
  computeFileWordsSignature,
  computeInternalLinkSettingsSignature,
} from "../provider/internal-link-word-signature";
import { InternalLinkWordProvider } from "../provider/InternalLinkWordProvider";
import { MatchStrategy } from "../provider/MatchStrategy";
import { SpecificMatchStrategy } from "../provider/SpecificMatchStrategy";
import type { WordsByFirstLetter } from "../provider/suggester";
import { suggestionUniqPredicate } from "../provider/suggester";
import type { Settings } from "../setting/settings";
import { FolderRankCache } from "../storage/FolderRankCache";
import { LinkRankIndex } from "../storage/LinkRankIndex";
import {
  type HitWord,
  SelectionHistoryStorage,
  type SelectionHistoryTree,
} from "../storage/SelectionHistoryStorage";
import { createTokenizer, type Tokenizer } from "../tokenizer/tokenizer";
import { TokenizeStrategy } from "../tokenizer/TokenizeStrategy";
import { uniqWith } from "../util/collection-helper";
import { DEFAULT_HISTORIES_PATH } from "../util/path";
import {
  applyQueryFirstLetterCase,
  encodeSpace,
  equalsAsLiterals,
  isInternalLink,
} from "../util/strings";
import { createActiveFileRankFreshness } from "./active-file-rank-freshness";
import { insertWithIsolatedUndoStep } from "./editor-insertion";
import type { CommandReturnType } from "./popup-commands";
import * as commands from "./popup-commands";
import type { ProviderStatusBar } from "./ProviderStatusBar";
import { isPureShortening } from "./suggestion-memory";

type SuggestionMemory = { word: string; words: Word[] };

function buildLogMessage(message: string, msec: number) {
  return `${message}: ${Math.round(msec)}[ms]`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Keys of `map` that `isLive` reports as absent from the fresh snapshot. */
function missingKeys<T>(
  map: Map<string, T> | undefined,
  isLive: (key: string) => boolean,
): Set<string> {
  const stale = new Set<string>();
  for (const key of map?.keys() ?? []) {
    if (!isLive(key)) {
      stale.add(key);
    }
  }
  return stale;
}

export type IndexedWords = {
  currentFile: WordsByFirstLetter;
  currentVault: WordsByFirstLetter;
  customDictionary: WordsByFirstLetter;
  internalLink: WordsByFirstLetter;
  frontMatter: { [key: string]: WordsByFirstLetter };
};

// This is an unsafe code..!!
interface UnsafeEditorSuggestInterface {
  scope: Scope & { keys: (KeymapEventHandler & { func: CallableFunction })[] };
  suggestions: {
    selectedItem: number;
    useSelectedItem(ev: Partial<KeyboardEvent>): void;
    setSelectedItem(selected: number, event: KeyboardEvent): void;
    values: Word[];
  };
  isOpen: boolean;
}

export class AutoCompleteSuggest
  extends EditorSuggest<Word>
  implements UnsafeEditorSuggestInterface
{
  app: App;
  settings: Settings;
  appHelper: AppHelper;
  statusBar: ProviderStatusBar;

  currentFileWordProvider: CurrentFileWordProvider;
  currentVaultWordProvider: CurrentVaultWordProvider;
  customDictionaryWordProvider: CustomDictionaryWordProvider;
  internalLinkWordProvider: InternalLinkWordProvider;
  frontMatterWordProvider: FrontMatterWordProvider;
  selectionHistoryStorage: SelectionHistoryStorage | undefined;
  linkRankIndex: LinkRankIndex;
  folderRankCache: FolderRankCache;
  folderAnnotationGeneration = 0;

  tokenizer: Tokenizer;
  debounceGetSuggestions: Debouncer<
    [EditorSuggestContext, (tokens: Word[]) => void],
    void
  >;
  debounceClose: Debouncer<[], void>;

  private debouncedRefreshCurrentFileTokens: Debouncer<[], Promise<void>>;
  /**
   * Debounced freshness for the active file's link rank stamps (see
   * createActiveFileRankFreshness): one restamp + rank-index dirty flag ≤300ms
   * after the first edit event of a burst, with no per-keystroke work.
   */
  activeFileRankFreshness: {
    schedule: (path: string | null) => void;
    cancel: () => void;
  };
  internalLinkGate?: InternalLinkIndexGate;

  runManually: boolean;
  completionMode: "prefix" | "partial" | "new";
  selectionLock = false;
  declare isOpen: boolean;

  contextStartCh: number;

  pastCurrentTokenSeparatedWhiteSpace = "";
  previousCurrentLine = "";

  // unsafe!!
  scope: UnsafeEditorSuggestInterface["scope"];
  suggestions: UnsafeEditorSuggestInterface["suggestions"];

  keymapEventHandler: KeymapEventHandler[] = [];
  modifyEventRef: EventRef;
  activeLeafChangeRef: EventRef;
  metadataCacheChangeRef: EventRef;
  metadataCacheResolveRef: EventRef;
  renameEventRef: EventRef;
  deleteEventRef: EventRef;
  createEventRef: EventRef;

  spareEditorSuggestContext: EditorSuggestContext | null = null;

  /** Set to true when the plugin is unloading; async handlers should bail out early. */
  private unloaded = false;

  // Pre-compiled regex patterns (rebuilt on settings change)
  private compiledSuppressPatterns: RegExp[] = [];
  private compiledFirstCharPattern: RegExp | null = null;
  private compiledPhraseSuppressPatterns: RegExp[] = [];

  private predictableCycleState: {
    originalToken: string;
    replacementStartCh: number;
    line: number;
    candidates: string[];
    currentIndex: number;
  } | null = null;

  /**
   * Cache for freeze-serve: when the next query is a pure shortening of a
   * single, offset-0 token, and the other serve guards hold, we replay the
   * previous suggestion list without recomputing it.
   *
   * Gate is string-shaped, not gesture-shaped: a shorter-prefix RETYPE serves
   * too, because the stored words are a valid superset and the offset===0
   * guard keeps the anchor stable.
   *
   * Serve guards: single token + offset 0 + completionMode matches the
   * configured match strategy + not in frontmatter + not run manually + not
   * excluded by excludeInternalLinksInCode.
   */
  private recentSuggestionMemory?: SuggestionMemory;

  /**
   * Internal-link suggestion value -> CSS color from the peer Link Colorer
   * plugin, rebuilt by `prepareInternalLinkSuggestionColors` on every
   * suggestion pass and never retained across passes. Empty unless the
   * `colorizeInternalLinkSuggestions` setting is on and the peer responds.
   */
  private internalLinkSuggestionColors: ReadonlyMap<string, string> = new Map();

  /** Incremented by updateSettings() to invalidate in-flight debounced runs. */
  private settingsEpoch = 0;

  private constructor(app: App, statusBar: ProviderStatusBar) {
    super(app);
    this.appHelper = new AppHelper(app);
    this.statusBar = statusBar;
  }

  triggerComplete(opt?: { fallbackLinkify?: boolean }) {
    const editor = this.appHelper.getCurrentEditor();
    const activeFile = this.app.workspace.getActiveFile();
    if (!editor || !activeFile) {
      return;
    }

    this.runManually = true;

    if (opt?.fallbackLinkify) {
      this.completionMode =
        this.completionMode === "prefix" ? "partial" : "new";
    }

    // XXX: Unsafe
    const trigger = (this as any).trigger;
    if (typeof trigger === "function") {
      trigger(editor, activeFile, true);
    }
  }

  hideCompletion() {
    this.close();
  }

  /**
   * This method update settings
   */
  async unsafeLoadHistoryData(): Promise<SelectionHistoryTree> {
    const historyPath = normalizePath(
      this.settings.intelligentSuggestionPrioritization.historyFilePath ||
        DEFAULT_HISTORIES_PATH,
    );
    if (await this.appHelper.exists(historyPath)) {
      return this.appHelper.loadJson<SelectionHistoryTree>(historyPath);
    }

    return {};
  }

  static async new(
    app: App,
    settings: Settings,
    statusBar: ProviderStatusBar,
    onPersistSelectionHistory: () => void,
  ): Promise<AutoCompleteSuggest> {
    const ins = new AutoCompleteSuggest(app, statusBar);

    // Assign settings before constructing the gate, whose constructor and
    // closures dereference ins.settings (computeSettingsSignature et al.).
    ins.settings = settings;

    ins.currentFileWordProvider = new CurrentFileWordProvider(
      ins.app,
      ins.appHelper,
    );
    ins.currentVaultWordProvider = new CurrentVaultWordProvider(
      ins.app,
      ins.appHelper,
    );
    ins.customDictionaryWordProvider = new CustomDictionaryWordProvider(
      ins.app,
      ins.appHelper,
    );
    ins.internalLinkWordProvider = new InternalLinkWordProvider(
      ins.app,
      ins.appHelper,
    );
    ins.frontMatterWordProvider = new FrontMatterWordProvider(
      ins.app,
      ins.appHelper,
    );

    ins.linkRankIndex = new LinkRankIndex(app);
    ins.folderRankCache = new FolderRankCache(app, ins.linkRankIndex);
    ins.settings = settings;
    ins.internalLinkGate = new InternalLinkIndexGate(
      {
        computeFileSignature: (path) => {
          const file =
            ins.appHelper.getMarkdownFileByPath(path) ??
            ({ path, basename: path.split("/").pop() ?? "" } as TFile);
          return computeFileWordsSignature(
            file,
            collectFileWordsParts(
              ins.app,
              ins.appHelper,
              file,
              ins.internalLinkSignatureOption,
            ),
          );
        },
        computeSettingsSignature: () =>
          computeInternalLinkSettingsSignature(ins.settings),
        isIndexEnabled: () => ins.settings.enableInternalLinkComplement,
        refreshFull: () => ins.refreshInternalLinkTokens(),
        patchFiles: (paths) => {
          ins.internalLinkWordProvider.patchFiles(paths);
          // Both modes: patch runs idle, and the sync restamp keeps tier-1
          // correctness immediately after targeted index updates. Forced,
          // because patchFiles replaces the word objects: the provider's
          // delta state cannot know that every stamp needs rewriting.
          ins.restampCurrentFileRankForActiveFile(true);
        },
        isIgnoredBasename: (path) => {
          const basename = path.split("/").pop() ?? "";
          return ins.isIgnoredInternalLinkBasename(basename);
        },
        requestAnnotationRefresh: () => ins.requestAnnotationRefresh(),
      },
      { idleThresholdMs: 2000, maxWaitMs: 10000, pollIntervalMs: 2000 },
    );

    await ins.updateSettings(settings);
    await ins.refreshIntelligentSuggestionPrioritization();

    ins.debouncedRefreshCurrentFileTokens = debounce(async () => {
      if (ins.unloaded) return;
      await ins.refreshCurrentFileTokens();
      if (ins.unloaded) return;
      if (ins.selectionHistoryStorage?.shouldPersist) {
        ins.selectionHistoryStorage.syncPersistVersion();
        onPersistSelectionHistory();
      }
    }, 300);

    ins.activeFileRankFreshness = createActiveFileRankFreshness({
      debounceFn: debounce,
      isActivePath: (path) =>
        path !== null && ins.appHelper.getActiveFile()?.path === path,
      isEnabled: () => ins.settings.folderPriority?.enabled ?? false,
      restamp: () => ins.restampCurrentFileRankForActiveFile(),
      markFilePartDirty: () => ins.linkRankIndex.markFilePartDirty(),
      isUnloaded: () => ins.unloaded,
    });

    ins.modifyEventRef = app.vault.on("modify", (f) => {
      if (ins.unloaded) return;
      if (f instanceof TFile && ins.appHelper.isActiveFile(f)) {
        ins.debouncedRefreshCurrentFileTokens();
        ins.activeFileRankFreshness.schedule(f.path);
      }
    });
    ins.renameEventRef = app.vault.on("rename", (file, oldPath) => {
      if (ins.unloaded) return;
      ins.linkRankIndex.onRename(oldPath, file.path);
      ins.folderRankCache.bumpStructure();
      ins.primeFolderSummaryIdle();
      ins.internalLinkGate?.requestStructureRefresh({
        kind: "rename",
        path: file.path,
        oldPath,
      });
    });
    ins.deleteEventRef = app.vault.on("delete", (file) => {
      if (ins.unloaded) return;
      ins.linkRankIndex.onDelete(file.path);
      ins.folderRankCache.bumpStructure();
      ins.primeFolderSummaryIdle();
      ins.internalLinkGate?.requestStructureRefresh({
        kind: "delete",
        path: file.path,
      });
    });
    ins.createEventRef = app.vault.on("create", (f) => {
      if (ins.unloaded) return;
      if (f instanceof TFile && f.extension === "md") {
        ins.linkRankIndex.markSourceStale(f.path);
        ins.folderRankCache.bumpStructure();
        ins.primeFolderSummaryIdle();
        ins.internalLinkGate?.requestStructureRefresh({
          kind: "create",
          path: f.path,
        });
      }
    });
    ins.activeLeafChangeRef = app.workspace.on(
      "active-leaf-change",
      async (_) => {
        if (ins.unloaded) return;
        ins.predictableCycleState = null;
        await ins.refreshCurrentFileTokens();
        if (ins.unloaded) return;
        const limitingFolder =
          ins.settings.folderPriority?.limitingFolder ?? "";
        // Sync tier-1 correctness on file switch, before annotate completes.
        ins.restampCurrentFileRankForActiveFile();
        if (limitingFolder !== "") {
          ins.internalLinkGate?.requestAnnotationRefresh();
        }
        ins.updateFrontMatterToken();
      },
    );

    ins.metadataCacheChangeRef = app.metadataCache.on("changed", async (f) => {
      if (ins.unloaded) return;
      ins.linkRankIndex.markSourceStale(f.path);
      ins.updateFrontMatterTokenIndex(f);
      if (!ins.appHelper.isActiveFile(f)) {
        ins.updateFrontMatterToken();
      } else {
        ins.activeFileRankFreshness.schedule(f.path);
      }
      ins.internalLinkGate?.requestSignatureCheck(f.path);
    });

    // Avoid referring to incorrect cache
    const cacheResolvedRef = app.metadataCache.on("resolved", async () => {
      if (ins.unloaded) return;
      ins.linkRankIndex.invalidate();
      ins.refreshInternalLinkTokens();
      ins.internalLinkGate?.populateSignatures(
        app.vault.getMarkdownFiles().map((f) => f.path),
      );
      ins.refreshFrontMatterTokens();
      // noinspection ES6MissingAwait
      ins.refreshCustomDictionaryTokens();
      // noinspection ES6MissingAwait
      ins.refreshCurrentVaultTokens();

      ins.app.metadataCache.offref(cacheResolvedRef);
    });

    // Resolution can land after "changed" for the same file; re-check the
    // signature once resolution is complete so phantoms are not left stale.
    ins.metadataCacheResolveRef = app.metadataCache.on("resolve", (f) => {
      if (ins.unloaded) return;
      ins.internalLinkGate?.requestSignatureCheck(f.path);
    });

    ins.completionMode = ins.matchStrategy.name;

    return ins;
  }

  predictableComplete() {
    const editor = this.appHelper.getCurrentEditor();
    if (!editor) {
      return;
    }

    const cursor = editor.getCursor();

    // Check if we are continuing an existing cycle
    if (this.predictableCycleState) {
      const state = this.predictableCycleState;
      const currentCandidate = state.candidates[state.currentIndex];
      const expectedCh = state.replacementStartCh + currentCandidate.length;
      if (cursor.line === state.line && cursor.ch === expectedCh) {
        // Advance to next candidate
        state.currentIndex = (state.currentIndex + 1) % state.candidates.length;
        const nextCandidate = state.candidates[state.currentIndex];
        insertWithIsolatedUndoStep(
          editor,
          nextCandidate,
          { line: state.line, ch: state.replacementStartCh },
          cursor,
        );
        this.close();
        this.debounceClose();
        return;
      }
      // Cursor moved or changed — reset cycle
      this.predictableCycleState = null;
    }

    // Start a new cycle
    const currentToken = this.tokenizer
      .tokenize(editor.getLine(cursor.line).slice(0, cursor.ch))
      .last();
    if (!currentToken) {
      return;
    }

    const candidates = this.collectPredictableCandidates(
      editor,
      cursor,
      currentToken,
    );
    // candidates always ends with originalToken; skip if it's the only entry
    if (candidates.length <= 1) {
      return;
    }

    const replacementStartCh = cursor.ch - currentToken.length;
    this.predictableCycleState = {
      originalToken: currentToken,
      replacementStartCh,
      line: cursor.line,
      candidates,
      currentIndex: 0,
    };

    const suggestion = candidates[0];
    insertWithIsolatedUndoStep(
      editor,
      suggestion,
      { line: cursor.line, ch: replacementStartCh },
      cursor,
    );

    this.close();
    this.debounceClose();
  }

  private collectPredictableCandidates(
    editor: Editor,
    cursor: EditorPosition,
    originalToken: string,
  ): string[] {
    const seen = new Set<string>();
    const candidates: string[] = [];

    const addIfNew = (token: string) => {
      if (
        token.startsWith(originalToken) &&
        token !== originalToken &&
        !seen.has(token)
      ) {
        seen.add(token);
        candidates.push(token);
      }
    };

    // Determine search range
    const visibleRange = this.appHelper.getVisibleLineRange();
    const rangeStart = visibleRange?.from ?? Math.max(cursor.line - 50, 0);
    const rangeEnd =
      visibleRange?.to ?? Math.min(cursor.line + 50, editor.lineCount() - 1);

    // Above cursor (nearest first)
    const textAbove = editor.getRange({ line: rangeStart, ch: 0 }, cursor);
    this.tokenizer.tokenize(textAbove).reverse().slice(1).forEach(addIfNew);

    // Below cursor
    const textBelow = editor.getRange(cursor, {
      line: rangeEnd,
      ch: editor.getLine(rangeEnd).length,
    });
    this.tokenizer.tokenize(textBelow).forEach(addIfNew);

    // Append original token at the end for cycling back
    candidates.push(originalToken);

    return candidates;
  }

  unregister() {
    this.unloaded = true;
    this.internalLinkGate?.stop();
    this.internalLinkGate?.clearSignatures();
    this.activeFileRankFreshness.cancel();
    this.app.vault.offref(this.modifyEventRef);
    this.app.workspace.offref(this.activeLeafChangeRef);
    this.app.metadataCache.offref(this.metadataCacheChangeRef);
    this.app.metadataCache.offref(this.metadataCacheResolveRef);
    this.app.vault.offref(this.renameEventRef);
    this.app.vault.offref(this.deleteEventRef);
    this.app.vault.offref(this.createEventRef);
  }

  // settings getters
  get tokenizerStrategy(): TokenizeStrategy {
    return TokenizeStrategy.fromName(this.settings.strategy);
  }

  get matchStrategy(): MatchStrategy {
    return MatchStrategy.fromName(this.settings.matchStrategy);
  }

  get frontMatterComplementStrategy(): SpecificMatchStrategy {
    return SpecificMatchStrategy.fromName(
      this.settings.frontMatterComplementMatchStrategy,
    );
  }

  get minNumberTriggered(): number {
    const globalMinChars =
      this.settings.minNumberOfCharactersTriggered ||
      this.tokenizerStrategy.triggerThreshold;

    const providerMinChars = [
      this.settings.currentFileMinNumberOfCharactersForTrigger,
      this.settings.currentVaultMinNumberOfCharactersForTrigger,
      this.settings.customDictionaryMinNumberOfCharactersForTrigger,
      this.settings.internalLinkMinNumberOfCharactersForTrigger,
    ].filter((x) => x > 0); // Only consider non-zero values

    if (providerMinChars.length === 0) {
      return globalMinChars;
    }

    return Math.min(globalMinChars, ...providerMinChars);
  }

  get currentFileMinNumberOfCharacters(): number {
    return (
      this.settings.currentFileMinNumberOfCharacters ||
      this.tokenizerStrategy.indexingThreshold
    );
  }

  get currentVaultMinNumberOfCharacters(): number {
    return (
      this.settings.currentVaultMinNumberOfCharacters ||
      this.tokenizerStrategy.indexingThreshold
    );
  }

  get descriptionOnSuggestion(): DescriptionOnSuggestion {
    return DescriptionOnSuggestion.fromName(
      this.settings.descriptionOnSuggestion,
    );
  }

  get excludeInternalLinkPrefixPathPatterns(): string[] {
    return this.settings.excludeInternalLinkPathPrefixPatterns
      .split("\n")
      .filter((x) => x);
  }

  // --- end ---

  get indexedWords(): IndexedWords {
    return {
      currentFile: this.currentFileWordProvider.wordsByFirstLetter,
      currentVault: this.currentVaultWordProvider.wordsByFirstLetter,
      customDictionary: this.customDictionaryWordProvider.wordsByFirstLetter,
      internalLink: this.internalLinkWordProvider.wordsByFirstLetter,
      frontMatter: this.frontMatterWordProvider.wordsByFirstLetterByKey,
    };
  }

  private get internalLinkSignatureOption(): CollectFileWordsPartsOption {
    return {
      excludePathPrefixPatterns: this.excludeInternalLinkPrefixPathPatterns,
      excludePathGlobPatterns:
        this.settings.excludeInternalLinkPathGlobPatterns,
      frontMatterKeyForExclusion:
        this.settings.frontMatterKeyForExclusionInternalLink,
      tagsForExclusion: this.settings.tagsForExclusionInternalLink,
    };
  }

  private isIgnoredInternalLinkBasename(basename: string): boolean {
    const patterns = this.internalLinkIgnoreTriggerPrefixPatterns;
    const lower = basename.toLowerCase();
    return patterns.some((pattern) => pattern.test(lower));
  }

  private get internalLinkIgnoreTriggerPrefixPatterns(): RegExp[] {
    return Array.from(
      new Set(
        this.settings.internalLinkIgnoreTriggerPrefixes
          .split(",")
          .map((prefix) => prefix.trim().toLowerCase())
          .filter((prefix) => prefix.length > 0),
      ),
    ).map(
      (prefix) =>
        new RegExp(`^${escapeRegExp(prefix)}[\\s\\-\\u2014\\u2013:_·]+`),
    );
  }

  requestAnnotationRefresh(): void {
    if (
      !this.settings.folderPriority?.enabled ||
      (this.settings.folderPriority.limitingFolder ?? "") === ""
    ) {
      return;
    }
    const capturedActivePath = this.appHelper.getActiveFile()?.path ?? null;
    const capturedLimitingFolder =
      this.settings.folderPriority.limitingFolder ?? "";
    this.scheduleFolderRankAnnotation(
      capturedActivePath,
      capturedLimitingFolder,
    );
  }

  private scheduleFolderRankAnnotation(
    capturedActivePath: string | null,
    capturedLimitingFolder: string,
  ): void {
    const generation = ++this.folderAnnotationGeneration;

    // Decouple folder prioritization from typing: defer heavy rank
    // computation (LinkRankIndex scan + FolderRankCache build) to idle.
    // Wave B: consume the annotate iterator in slices budgeted by the rIC
    // deadline (or a 2000-word fallback when rIC is unavailable).
    let iterator: Generator<void> | null = null;
    let capturedRankData: LinkRankData | undefined;
    let rankDataTried = false;

    const runSlice = (deadline: any) => {
      if (this.unloaded) return;
      if (generation !== this.folderAnnotationGeneration) return;
      if (!this.settings?.folderPriority?.enabled) return;
      if ((this.settings.folderPriority?.limitingFolder ?? "") === "") return;

      if (!iterator && !rankDataTried) {
        rankDataTried = true;
        try {
          const rankData = this.linkRankIndex.getRankData(
            capturedActivePath,
            capturedLimitingFolder,
          );
          capturedRankData = rankData;
          iterator = this.internalLinkWordProvider.createAnnotateIterator(
            capturedActivePath,
            capturedLimitingFolder,
            rankData,
            this.folderRankCache,
          );
        } catch {
          iterator = null;
          return;
        }
      }
      if (!iterator) return;

      const MAX_WORDS_PER_SLICE = 2000;
      let processed = 0;
      while (true) {
        const res = iterator.next();
        processed++;
        if (res.done) {
          iterator = null;
          // The annotation captured rankData at its start; a freshness
          // restamp may have run mid-pass and later slices overwrote its
          // stamps with the stale data. Re-align every stamp by force —
          // with the captured path: if the user switched files mid-pass
          // the generation guard aborted these slices long before done.
          if (this.settings?.folderPriority?.enabled && !this.unloaded) {
            const snap = this.internalLinkWordProvider.restampCurrentFileRank(
              capturedActivePath,
              true,
            );
            // The forced restamp covers the snapshot's own keys, but the
            // captured (stale) rankData may also have stamped keys the live
            // snapshot no longer has — resurrected tier-1 priority nothing
            // later would repair. Demote every captured key that is absent
            // from the fresh snapshot.
            if (snap && capturedRankData) {
              const hasTargetKey = (key: string) =>
                snap.targets.has(key) || snap.targetOffsets.has(key);
              const hasUnresolvedName = (key: string) =>
                snap.unresolvedNames.has(key) ||
                snap.unresolvedNameOffsets.has(key);
              const staleTargets = new Set([
                ...missingKeys(
                  capturedRankData.currentFileTargets,
                  hasTargetKey,
                ),
                ...missingKeys(
                  capturedRankData.currentFileTargetOffsets,
                  hasTargetKey,
                ),
              ]);
              const staleNames = new Set([
                ...missingKeys(
                  capturedRankData.currentFileUnresolvedNames,
                  hasUnresolvedName,
                ),
                ...missingKeys(
                  capturedRankData.currentFileUnresolvedNameOffsets,
                  hasUnresolvedName,
                ),
              ]);
              this.internalLinkWordProvider.demoteStaleStampKeys(
                staleTargets,
                staleNames,
              );
            }
          }
          break;
        }
        const hasTime =
          deadline && typeof deadline.timeRemaining === "function"
            ? deadline.timeRemaining() > 2
            : true;
        const underBudget = processed < MAX_WORDS_PER_SLICE;
        if (!hasTime || !underBudget) break;
      }

      if (
        iterator &&
        generation === this.folderAnnotationGeneration &&
        !this.unloaded
      ) {
        const ric = (globalThis as { requestIdleCallback?: Function })
          .requestIdleCallback;
        if (typeof ric === "function") {
          ric((d: any) => runSlice(d), { timeout: 4000 });
        } else {
          setTimeout(() => runSlice(undefined), 0);
        }
      }
    };

    const ric = (globalThis as { requestIdleCallback?: Function })
      .requestIdleCallback;
    if (typeof ric === "function") {
      ric((d: any) => runSlice(d), { timeout: 4000 });
    } else {
      setTimeout(() => runSlice(undefined), 0);
    }
  }

  async updateSettings(settings: Settings) {
    this.settings = settings;
    this.recentSuggestionMemory = undefined;
    this.settingsEpoch++;
    this.linkRankIndex.invalidate();
    this.folderRankCache.invalidate();
    this.internalLinkGate?.noteSettingsChanged();

    // Pre-compile regex patterns on settings change to avoid creating RegExp on every keystroke
    this.compiledSuppressPatterns = settings.patternsToSuppressTrigger
      .map((p) => {
        try {
          return new RegExp(p);
        } catch {
          console.warn(
            `Various Complements w/ Folder Priority: Invalid suppress trigger pattern skipped: ${p}`,
          );
          return null;
        }
      })
      .filter((r): r is RegExp => r !== null);

    try {
      this.compiledFirstCharPattern = new RegExp(
        `^[${settings.firstCharactersDisableSuggestions}]`,
      );
    } catch {
      console.warn(
        `Various Complements w/ Folder Priority: Invalid firstCharactersDisableSuggestions pattern skipped: ${settings.firstCharactersDisableSuggestions}`,
      );
      this.compiledFirstCharPattern = null;
    }

    this.compiledPhraseSuppressPatterns =
      settings.phrasePatternsToSuppressTrigger
        .map((p) => {
          try {
            return new RegExp(`^${p}$`);
          } catch {
            console.warn(
              `Various Complements w/ Folder Priority: Invalid phrase suppress trigger pattern skipped: ${p}`,
            );
            return null;
          }
        })
        .filter((r): r is RegExp => r !== null);

    this.statusBar.setMatchStrategy(this.matchStrategy);
    this.statusBar.setComplementAutomatically(
      this.settings.complementAutomatically,
    );

    try {
      this.tokenizer = await createTokenizer(
        this.tokenizerStrategy,
        this.app,
        this.settings,
      );
    } catch (e: any) {
      new Notice(e.message);
    }
    this.currentFileWordProvider.setSettings(this.tokenizer);
    this.currentVaultWordProvider.setSettings(
      this.tokenizer,
      settings.includeCurrentVaultPathPrefixPatterns
        .split("\n")
        .filter((x) => x),
      settings.excludeCurrentVaultPathPrefixPatterns
        .split("\n")
        .filter((x) => x),
      settings.excludeCurrentVaultPathGlobPatterns,
      settings.includeCurrentVaultOnlyFilesUnderCurrentDirectory,
    );
    this.customDictionaryWordProvider.setSettings(
      settings.customDictionaryPaths.split("\n").filter((x) => x),
      ColumnDelimiter.fromName(settings.columnDelimiter),
      settings.delimiterToDivideSuggestionsForDisplayFromInsertion || null,
    );

    // delayMilliSeconds: computational perf favors ~200ms debounce, but UX caps useful delay at ~70ms max.
    this.debounceGetSuggestions = debounce(
      (context: EditorSuggestContext, cb: (words: Word[]) => void) => {
        const epochAtStart = this.settingsEpoch;
        const start = performance.now();

        this.showDebugLog(() => `[context.query]: ${context.query}`);
        const parsedQuery = JSON.parse(context.query) as {
          currentFrontMatter?: string;
          completionMode: AutoCompleteSuggest["completionMode"];
          queries: {
            word: string;
            offset: number;
          }[];
        };

        const createNewLinkSuggestions = (): Word[] =>
          parsedQuery.queries
            .slice()
            .reverse()
            .filter((q) => q.word.length >= this.minNumberTriggered)
            .map((q) => ({
              value: q.word,
              createdPath: "FIXME: ",
              type: "internalLink",
              phantom: true,
              offset: q.offset,
            }));

        // Serves one suggestion pass: colorize-then-callback, so the pass-scoped
        // color map is ready before any row renders.
        const serve = (words: Word[]): void => {
          this.prepareInternalLinkSuggestionColors(words);
          cb(words);
        };

        if (parsedQuery.completionMode === "new") {
          serve(createNewLinkSuggestions());
          return;
        }

        const matchStrategy = MatchStrategy.fromName(
          parsedQuery.completionMode,
        );

        // Exclude internal link candidates at collection time (so the result
        // still fills up to "Max number of suggestions") when the cursor is in
        // a code environment. Skipped during the explicit linkify fallback
        // (completionMode diverges from the configured strategy), which is an
        // intentional link action by the user. Computed once: cheap inline
        // check first, heavy O(N) code-block scan last.
        const excludeInternalLinkInCode =
          this.settings.excludeInternalLinksInCode &&
          this.completionMode === this.matchStrategy.name &&
          (this.appHelper.inInlineCode(context.editor) ||
            this.appHelper.inCodeBlock(context.editor));

        const qFiltered = parsedQuery.queries.filter(
          (x, i, xs) =>
            parsedQuery.currentFrontMatter ||
            (this.settings.minNumberOfWordsTriggeredPhrase + i - 1 <
              xs.length &&
              x.word.length >= this.minNumberTriggered &&
              !x.word.endsWith(" ")),
        );

        if (
          !parsedQuery.currentFrontMatter &&
          qFiltered.length === 1 &&
          qFiltered[0].offset === 0 &&
          !this.runManually &&
          !excludeInternalLinkInCode &&
          parsedQuery.completionMode === this.matchStrategy.name &&
          this.recentSuggestionMemory &&
          epochAtStart === this.settingsEpoch &&
          isPureShortening(this.recentSuggestionMemory.word, qFiltered[0].word)
        ) {
          serve(this.recentSuggestionMemory.words);
          return;
        }

        let words = qFiltered
          .map((q) => {
            const handler =
              parsedQuery.currentFrontMatter &&
              this.frontMatterComplementStrategy !==
                SpecificMatchStrategy.INHERIT
                ? this.frontMatterComplementStrategy.handler
                : matchStrategy.handler;
            return handler(
              this.indexedWords,
              q.word,
              this.settings.maxNumberOfSuggestions,
              {
                frontMatter: parsedQuery.currentFrontMatter,
                selectionHistoryStorage: this.selectionHistoryStorage,
                fuzzy: this.settings.fuzzyMatch
                  ? {
                      minMatchScore: this.settings.minFuzzyMatchScore,
                    }
                  : undefined,
                providerMinChars: {
                  currentFile:
                    this.settings.currentFileMinNumberOfCharactersForTrigger,
                  currentVault:
                    this.settings.currentVaultMinNumberOfCharactersForTrigger,
                  customDictionary:
                    this.settings
                      .customDictionaryMinNumberOfCharactersForTrigger,
                  internalLink:
                    this.settings.internalLinkMinNumberOfCharactersForTrigger,
                },
                globalMinChar:
                  this.settings.minNumberOfCharactersTriggered ||
                  this.tokenizerStrategy.triggerThreshold,
                folderPriority: this.settings.folderPriority?.enabled
                  ? {
                      enabled: true,
                      currentFilePath:
                        this.appHelper.getActiveFile()?.path ?? null,
                      limitingFolder:
                        this.settings.folderPriority.limitingFolder ?? "",
                      // Decoupled from keystroke path: ranks precomputed at refresh.
                    }
                  : undefined,
                prioritizeAliases: this.settings.prioritizeAliases,
                excludeInternalLink: excludeInternalLinkInCode,
              },
            ).map((word) => ({ ...word, offset: q.offset }));
          })
          .flat()
          .sort((a, b) => Number(a.fuzzy) - Number(b.fuzzy));

        // Fallback linkify and partial completion mode
        if (
          this.completionMode != this.matchStrategy.name &&
          this.completionMode === "partial"
        ) {
          words = words.filter((x) => x.type === "internalLink");
          if (words.length === 0) {
            serve(createNewLinkSuggestions());
            return;
          }
        }

        if (this.settings.excludeSelfInternalLink) {
          words = words.filter(
            (x) =>
              x.type !== "internalLink" ||
              x.createdPath !== this.appHelper.getActiveFile()?.path,
          );
        }

        if (this.settings.excludeExistingInActiveFileInternalLinks) {
          const activeFile = this.appHelper.getActiveFile()!;
          const linkPaths = this.appHelper.getResolvedLinks(activeFile);
          words = words.filter(
            (x) =>
              x.type !== "internalLink" || !linkPaths.includes(x.createdPath),
          );
        }

        const finalWords = uniqWith(words, suggestionUniqPredicate).slice(
          0,
          this.settings.maxNumberOfSuggestions,
        );

        serve(finalWords);

        if (
          !parsedQuery.currentFrontMatter &&
          qFiltered.length === 1 &&
          qFiltered[0].offset === 0 &&
          !this.runManually &&
          epochAtStart === this.settingsEpoch
        ) {
          this.recentSuggestionMemory = {
            word: qFiltered[0].word,
            words: finalWords.map((w) => ({ ...w })),
          };
        }

        this.showDebugLog(() =>
          buildLogMessage("Get suggestions", performance.now() - start),
        );
      },
      this.settings.delayMilliSeconds,
      true,
    );

    this.debounceClose = debounce(() => {
      this.close();
    }, this.settings.delayMilliSeconds + 50);

    this.registerHotkeys();
  }

  private registerKeyAsIgnored(modifiers: Modifier[], key: string | null) {
    this.keymapEventHandler.push(
      this.scope.register(modifiers, key, (evt) => {
        if (evt.isComposing) {
          return;
        }

        this.close();
        return true;
      }),
    );
  }

  private setHotKey(
    name: keyof Settings["hotkeys"],
    handler: (evt: KeyboardEvent) => CommandReturnType,
  ) {
    this.settings.hotkeys[name].forEach((hk) => {
      this.keymapEventHandler.push(
        this.scope.register(hk.modifiers, hk.key, handler),
      );
    });
  }

  private setHotKeys(...params: Parameters<typeof this.setHotKey>[]) {
    params.forEach((args) => this.setHotKey(...args));
  }

  private registerHotkeys() {
    // Clear
    this.keymapEventHandler.forEach((x) => this.scope.unregister(x));
    this.keymapEventHandler = [];

    // Ignored
    const ipKeys = ["Enter", "Tab", "ArrowUp", "ArrowDown", "Home", "End"];
    this.scope.keys
      .filter((x) =>
        ipKeys
          .map((x) => x.toLowerCase())
          .includes((x.key ?? "").toLowerCase()),
      )
      .forEach((x) => this.scope.unregister(x));
    // propagateESC
    const esc = this.scope.keys.find((x) => x.key?.toLowerCase() === "escape");
    if (esc) {
      esc.func = () => {
        this.close();
        return this.settings.propagateEsc;
      };
    }

    // Set hotkeys
    this.setHotKeys(
      ["select", (evt) => commands.select(this, evt)],
      ["up", (evt) => commands.selectPrevious(this, evt)],
      ["down", (evt) => commands.selectNext(this, evt)],
      ["select 1st", (evt) => commands.select(this, evt, 0)],
      ["select 2nd", (evt) => commands.select(this, evt, 1)],
      ["select 3rd", (evt) => commands.select(this, evt, 2)],
      ["select 4th", (evt) => commands.select(this, evt, 3)],
      ["select 5th", (evt) => commands.select(this, evt, 4)],
      ["select 6th", (evt) => commands.select(this, evt, 5)],
      ["select 7th", (evt) => commands.select(this, evt, 6)],
      ["select 8th", (evt) => commands.select(this, evt, 7)],
      ["select 9th", (evt) => commands.select(this, evt, 8)],
      [
        "select with custom alias",
        (evt) => {
          // For restore the context of suggestions to insert editor after submitted input
          this.spareEditorSuggestContext = this.context;

          commands.selectWithCustomAlias(this, evt).then((item) => {
            if (item) {
              this.selectSuggestion(item);
            }
          });
          return false;
        },
      ],
      [
        "select with custom alias and add to aliases",
        (evt) => {
          // For restore the context of suggestions to insert editor after submitted input
          this.spareEditorSuggestContext = this.context;

          commands
            .selectWithCustomAliasAndAddToAliases(this, evt)
            .then((item) => {
              if (item) {
                this.selectSuggestion(item);
              }
            });
          return false;
        },
      ],
      [
        "select with query alias",
        (evt) => {
          const item = commands.selectWithQueryAlias(this, evt);
          if (item) {
            this.selectSuggestion(item);
          }
          return false;
        },
      ],
      ["open", (_) => commands.open(this)],
      ["completion", (_) => commands.completion(this)],
      ["insert as text", (evt) => commands.insertAsText(this, evt)],
    );

    // propagate
    ipKeys.forEach((x) => this.registerKeyAsIgnored([], x));
  }

  async refreshCurrentFileTokens(): Promise<void> {
    const start = performance.now();
    this.statusBar.setCurrentFileIndexing();

    if (!this.settings.enableCurrentFileComplement) {
      this.statusBar.setCurrentFileDisabled();
      this.currentFileWordProvider.clearWords();
      this.showDebugLog(() =>
        buildLogMessage(
          "👢 Skip: Index current file tokens",
          performance.now() - start,
        ),
      );
      return;
    }

    await this.currentFileWordProvider.refreshWords({
      onlyEnglish: this.settings.onlyComplementEnglishOnCurrentFileComplement,
      minNumberOfCharacters: this.currentFileMinNumberOfCharacters,
      makeSynonymAboutEmoji: this.settings.matchingWithoutEmoji,
      makeSynonymAboutAccentsDiacritics:
        this.settings.treatAccentDiacriticsAsAlphabeticCharacters,
      excludeWordPatterns: this.settings.excludeCurrentFileWordPatterns,
    });

    this.statusBar.setCurrentFileIndexed(
      this.currentFileWordProvider.wordCount,
    );
    this.showDebugLog(() =>
      buildLogMessage("Index current file tokens", performance.now() - start),
    );
  }

  async refreshCurrentVaultTokens(): Promise<void> {
    const start = performance.now();
    this.statusBar.setCurrentVaultIndexing();

    if (!this.settings.enableCurrentVaultComplement) {
      this.statusBar.setCurrentVaultDisabled();
      this.currentVaultWordProvider.clearWords();
      this.showDebugLog(() =>
        buildLogMessage(
          "👢 Skip: Index current vault tokens",
          performance.now() - start,
        ),
      );
      return;
    }

    await this.currentVaultWordProvider.refreshWords({
      minNumberOfCharacters: this.currentVaultMinNumberOfCharacters,
      makeSynonymAboutEmoji: this.settings.matchingWithoutEmoji,
      makeSynonymAboutAccentsDiacritics:
        this.settings.treatAccentDiacriticsAsAlphabeticCharacters,
      excludeWordPatterns: this.settings.excludeCurrentVaultWordPatterns,
    });

    this.statusBar.setCurrentVaultIndexed(
      this.currentVaultWordProvider.wordCount,
    );
    this.showDebugLog(() =>
      buildLogMessage("Index current vault tokens", performance.now() - start),
    );
  }

  async refreshCustomDictionaryTokens(): Promise<void> {
    const start = performance.now();
    this.statusBar.setCustomDictionaryIndexing();

    if (!this.settings.enableCustomDictionaryComplement) {
      this.statusBar.setCustomDictionaryDisabled();
      this.customDictionaryWordProvider.clearWords();
      this.showDebugLog(() =>
        buildLogMessage(
          "👢Skip: Index custom dictionary tokens",
          performance.now() - start,
        ),
      );
      return;
    }

    await this.customDictionaryWordProvider.refreshCustomWords({
      regexp: this.settings.customDictionaryWordRegexPattern,
      delimiterForHide: this.settings.delimiterToHideSuggestion || undefined,
      delimiterForDisplay:
        this.settings.delimiterToDivideSuggestionsForDisplayFromInsertion ||
        undefined,
      caretSymbol:
        this.settings.caretLocationSymbolAfterComplement || undefined,
      makeSynonymAboutEmoji: this.settings.matchingWithoutEmoji,
      makeSynonymAboutAccentsDiacritics:
        this.settings.treatAccentDiacriticsAsAlphabeticCharacters,
    });

    this.statusBar.setCustomDictionaryIndexed(
      this.customDictionaryWordProvider.wordCount,
    );
    this.showDebugLog(() =>
      buildLogMessage(
        "Index custom dictionary tokens",
        performance.now() - start,
      ),
    );
  }

  primeFolderSummaryIdle(): void {
    const prime = () => {
      if (this.unloaded) return;
      if (this.settings?.folderPriority?.enabled) {
        try {
          this.folderRankCache.primeSummary();
        } catch {
          // best-effort; cache rebuilds lazily anyway
        }
      }
    };
    const ric = (globalThis as { requestIdleCallback?: Function })
      .requestIdleCallback;
    if (typeof ric === "function") {
      ric(prime, { timeout: 2000 });
    } else {
      setTimeout(prime, 0);
    }
  }

  /**
   * Sync restamp of the active file's link rank stamps, gated on the folder
   * priority setting: with folder priority disabled the stamps are unused by
   * the comparator, so words must not be mutated.
   */
  restampCurrentFileRankForActiveFile(force = false): void {
    if (!(this.settings.folderPriority?.enabled ?? false)) {
      return;
    }
    this.internalLinkWordProvider.restampCurrentFileRank(
      this.appHelper.getActiveFile()?.path ?? null,
      force,
    );
  }

  refreshInternalLinkTokens(): void {
    const start = performance.now();
    this.statusBar.setInternalLinkIndexing();

    if (!this.settings.enableInternalLinkComplement) {
      this.statusBar.setInternalLinkDisabled();
      this.internalLinkWordProvider.clearWords();
      this.showDebugLog(() =>
        buildLogMessage(
          "👢Skip: Index internal link tokens",
          performance.now() - start,
        ),
      );
      return;
    }

    this.internalLinkWordProvider.refreshWords({
      wordAsInternalLinkAlias: this.settings.suggestInternalLinkWithAlias,
      suppressBasenameWhenAliases: this.settings.suggestAliasesOnly,
      excludePathPrefixPatterns: this.excludeInternalLinkPrefixPathPatterns,
      excludePathGlobPatterns:
        this.settings.excludeInternalLinkPathGlobPatterns,
      makeSynonymAboutEmoji: this.settings.matchingWithoutEmoji,
      makeSynonymAboutAccentsDiacritics:
        this.settings.treatAccentDiacriticsAsAlphabeticCharacters,
      frontMatterKeyForExclusion:
        this.settings.frontMatterKeyForExclusionInternalLink,
      tagsForExclusion: this.settings.tagsForExclusionInternalLink,
      excludeUnresolvedLinks: this.settings.excludeUnresolvedInternalLinks,
      ignorePrefixes: Array.from(
        new Set(
          this.settings.internalLinkIgnoreTriggerPrefixes
            .split(",")
            .map((prefix) => prefix.trim().toLowerCase())
            .filter((prefix) => prefix.length > 0),
        ),
      ),
    });

    // Annotate scheduling is delegated to the gate (patch/restructure paths
    // only). The Tier-1 full rebuild keeps a cheap current-file rank restamp
    // for transient words without triggering an O(vault) annotate pass.
    // Forced deliberately: clearWords already resets the delta state, but the
    // full stamp rewrite must not depend on that internal reset.
    this.restampCurrentFileRankForActiveFile(true);

    this.statusBar.setInternalLinkIndexed(
      this.internalLinkWordProvider.wordCount,
    );

    this.primeFolderSummaryIdle();

    this.showDebugLog(() =>
      buildLogMessage("Index internal link tokens", performance.now() - start),
    );
  }

  refreshFrontMatterTokens(): void {
    const start = performance.now();
    this.statusBar.setFrontMatterIndexing();

    if (!this.settings.enableFrontMatterComplement) {
      this.statusBar.setFrontMatterDisabled();
      this.frontMatterWordProvider.clearWords();
      this.showDebugLog(() =>
        buildLogMessage(
          "👢Skip: Index front matter tokens",
          performance.now() - start,
        ),
      );
      return;
    }

    this.frontMatterWordProvider.refreshWords();

    this.statusBar.setFrontMatterIndexed(
      this.frontMatterWordProvider.wordCount,
    );
    this.showDebugLog(() =>
      buildLogMessage("Index front matter tokens", performance.now() - start),
    );
  }

  async refreshIntelligentSuggestionPrioritization(): Promise<void> {
    // Need to migration
    if (this.settings.intelligentSuggestionPrioritization.enabled) {
      this.selectionHistoryStorage = new SelectionHistoryStorage(
        await this.unsafeLoadHistoryData(),
        this.settings.intelligentSuggestionPrioritization.maxDaysToKeepHistory,
        this.settings.intelligentSuggestionPrioritization
          .maxNumberOfHistoryToKeep,
      );
      this.selectionHistoryStorage.purge();
    } else {
      this.selectionHistoryStorage = undefined;
    }
  }

  updateFrontMatterTokenIndex(file: TFile): void {
    const start = performance.now();
    if (!this.settings.enableFrontMatterComplement) {
      this.showDebugLog(() =>
        buildLogMessage(
          "👢Skip: Update front matter token index",
          performance.now() - start,
        ),
      );
      return;
    }

    this.frontMatterWordProvider.updateWordIndex(file);

    this.showDebugLog(() =>
      buildLogMessage(
        "Update front matter token index",
        performance.now() - start,
      ),
    );
  }

  updateFrontMatterToken(): void {
    const start = performance.now();
    if (!this.settings.enableFrontMatterComplement) {
      this.showDebugLog(() =>
        buildLogMessage(
          "👢Skip: Update front matter token",
          performance.now() - start,
        ),
      );
      return;
    }

    this.frontMatterWordProvider.updateWords();
    this.statusBar.setFrontMatterIndexed(
      this.frontMatterWordProvider.wordCount,
    );

    this.showDebugLog(() =>
      buildLogMessage("Update front matter token", performance.now() - start),
    );
  }

  onTrigger(
    cursor: EditorPosition,
    editor: Editor,
  ): EditorSuggestTriggerInfo | null {
    this.internalLinkGate?.noteKeystroke();

    const start = performance.now();

    const showDebugLog = (message: string) => {
      this.showDebugLog(() => `[onTrigger] ${message}`);
    };
    const onReturnNull = (message: string) => {
      showDebugLog(message);
      this.runManually = false;
      this.completionMode = this.matchStrategy.name;
      this.close();
    };

    if (
      !this.settings.complementAutomatically &&
      !this.isOpen &&
      !this.runManually
    ) {
      onReturnNull("Don't show suggestions");
      return null;
    }

    if (
      this.settings.disableSuggestionsDuringImeOn &&
      this.appHelper.isIMEOn() &&
      !this.runManually
    ) {
      onReturnNull("Don't show suggestions for IME");
      return null;
    }

    const currentFrontMatter = this.settings.enableFrontMatterComplement
      ? this.appHelper.getCurrentFrontMatter()
      : undefined;
    showDebugLog(`Current front matter is ${currentFrontMatter}`);

    const cl = this.appHelper.getCurrentLine(editor);
    if (
      equalsAsLiterals(this.previousCurrentLine, cl) &&
      !this.runManually &&
      !currentFrontMatter &&
      !this.isOpen
    ) {
      this.previousCurrentLine = cl;
      onReturnNull("Don't show suggestions because there are no changes");
      return null;
    }
    this.previousCurrentLine = cl;

    const currentLineUntilCursor =
      this.appHelper.getCurrentLineUntilCursor(editor);
    if (currentLineUntilCursor.startsWith("---")) {
      onReturnNull(
        "Don't show suggestions because it supposes front matter or horizontal line",
      );
      return null;
    }
    const suppressedPattern = this.compiledSuppressPatterns.find((re) =>
      re.test(currentLineUntilCursor),
    );
    if (suppressedPattern) {
      onReturnNull(
        `Don't show suggestions because it is the ignored pattern: ${suppressedPattern}`,
      );
      return null;
    }

    if (
      this.settings.disableSuggestionsInMathBlock &&
      this.appHelper.inMathBlock(editor)
    ) {
      onReturnNull(
        `Suggestions are disabled while the cursor is inside a Math block.`,
      );
      return null;
    }

    if (
      this.settings.disableSuggestionsInCodeBlock &&
      this.appHelper.inCodeBlock(editor)
    ) {
      onReturnNull(
        `Suggestions are disabled while the cursor is inside a Code block.`,
      );
      return null;
    }

    const tokens = this.tokenizer.tokenize(currentLineUntilCursor, true);
    showDebugLog(`tokens is ${tokens}`);

    const tokenized = this.tokenizer.recursiveTokenize(currentLineUntilCursor);
    let currentTokens = tokenized.slice(
      tokenized.length > this.settings.maxNumberOfWordsAsPhrase
        ? tokenized.length - this.settings.maxNumberOfWordsAsPhrase
        : 0,
    );
    showDebugLog(`currentTokens is ${JSON.stringify(currentTokens)}`);

    const currentPhrase = currentTokens.first()?.word;
    showDebugLog(`currentPhrase is ${currentPhrase}`);
    if (!currentPhrase) {
      onReturnNull(`Don't show suggestions because currentPhrase is empty`);
      return null;
    }

    const currentTokenSeparatedWhiteSpace =
      currentLineUntilCursor.split(" ").last() ?? "";
    if (
      currentTokenSeparatedWhiteSpace ===
        this.pastCurrentTokenSeparatedWhiteSpace &&
      !this.runManually &&
      !this.isOpen
    ) {
      onReturnNull(
        `Don't show suggestions because currentTokenSeparatedWhiteSpace doesn't change`,
      );
      return null;
    }
    this.pastCurrentTokenSeparatedWhiteSpace = currentTokenSeparatedWhiteSpace;
    if (
      this.compiledFirstCharPattern &&
      this.compiledFirstCharPattern.test(currentTokenSeparatedWhiteSpace)
    ) {
      onReturnNull(
        `Don't show suggestions for avoiding to conflict with the other commands.`,
      );
      return null;
    }

    if (
      currentPhrase.length === 1 &&
      Boolean(currentPhrase.match(this.tokenizer.getTrimPattern("input")))
    ) {
      onReturnNull(
        `Don't show suggestions because currentPhrase is TRIM_PATTERN`,
      );
      return null;
    }

    if (
      !this.runManually &&
      !currentFrontMatter &&
      currentPhrase.length < this.minNumberTriggered
    ) {
      onReturnNull(
        "Don't show suggestions because currentPhrase is less than minNumberTriggered option",
      );
      return null;
    }

    if (this.runManually) {
      this.setSelectionLock(false);
    } else {
      this.setSelectionLock(this.settings.noAutoFocusUntilCycle);
    }

    showDebugLog(buildLogMessage("onTrigger", performance.now() - start));
    this.runManually = false;

    const suppressedTokens =
      this.compiledPhraseSuppressPatterns.length === 0 || currentFrontMatter
        ? currentTokens
        : currentTokens.filter((t) =>
            this.compiledPhraseSuppressPatterns.every((re) => !re.test(t.word)),
          );
    if (suppressedTokens.length === 0) {
      onReturnNull(
        "Don't show suggestions because all tokens are ignored by token pattern",
      );
      return null;
    }

    // Hack implementation for Front matter complement
    const currentToken = currentTokens.last()!.word;
    if (currentFrontMatter && currentToken.match(/[^ ] $/)) {
      currentTokens.push({ word: "", offset: currentLineUntilCursor.length });
    }

    // For multi-word completion
    this.contextStartCh = cursor.ch - currentPhrase.length;

    return {
      start: {
        ch: cursor.ch - (currentTokens.last()?.word?.length ?? 0), // For multi-word completion
        line: cursor.line,
      },
      end: cursor,
      query: JSON.stringify({
        currentFrontMatter,
        completionMode: this.completionMode,
        queries: suppressedTokens.map((x) => ({
          ...x,
          offset: x.offset - currentTokens[0].offset,
        })),
      }),
    };
  }

  getSuggestions(context: EditorSuggestContext): Word[] | Promise<Word[]> {
    return new Promise((resolve) => {
      this.debounceGetSuggestions(context, (words) => {
        resolve(words);
      });
    });
  }

  /**
   * Rebuilds the pass-scoped value -> color map for internal-link words.
   *
   * Performance contract (AGENTS.md): when `colorizeInternalLinkSuggestions`
   * is off this is a no-op besides clearing a possibly stale map — no peer
   * detection, no allocation. When on, work is O(served suggestions) plus one
   * peer read per pass; no `vault.getMarkdownFiles()`, nothing retained.
   */
  private prepareInternalLinkSuggestionColors(words: readonly Word[]): void {
    if (!this.settings.colorizeInternalLinkSuggestions) {
      if (this.internalLinkSuggestionColors.size > 0) {
        this.internalLinkSuggestionColors = new Map();
      }
      return;
    }

    const targets = words.filter(
      (word): word is InternalLinkWord => word.type === "internalLink",
    );
    if (targets.length === 0) {
      this.internalLinkSuggestionColors = new Map();
      return;
    }

    const { map, note } = buildInternalLinkSuggestionColors(
      this.app,
      targets.map((word) => ({
        value: word.value,
        createdPath: word.createdPath,
        phantom: word.phantom ?? false,
      })),
      {
        enabled: true,
        // The source the user picked for the colorize A/B test (see
        // ColorizeSource): 'cachedOnly' colors only links the peer has
        // already pinned; any other stored value means the default 'any'
        // chain (the helper normalizes).
        source: this.settings.colorizeInternalLinkSuggestionsSource,
        // VC inserts `[alias](path.md)` when the vault's useMarkdownLinks is
        // on; wiki-format links never carry the extension. LC keys colors by
        // the target as written, so the probe key must follow the format.
        useMarkdownLinkFormat: !this.appHelper.useWikiLinks,
      },
    );
    this.internalLinkSuggestionColors = map;

    if (note) {
      this.showDebugLog(() => note);
    }
  }

  renderSuggestion(word: Word, el: HTMLElement): void {
    const base = createDiv();

    let text = word.value;
    if (
      word.type === "customDictionary" &&
      word.insertedText &&
      this.settings.displayedTextSuffix
    ) {
      text += this.settings.displayedTextSuffix;
    }

    // Link Colorer paints links with inline styles in the editor, so the
    // suggestion row needs an inline `color` too. `attr` stays undefined for
    // non-internal-link words and uncolored words, rendering exactly as before.
    const colorAttr =
      this.settings.colorizeInternalLinkSuggestions &&
      word.type === "internalLink"
        ? suggestionRowColorStyleAttr(
            this.internalLinkSuggestionColors.get(word.value),
          )
        : undefined;

    base.createDiv({
      text,
      cls:
        word.type === "internalLink" && word.aliasMeta
          ? "various-complements__suggestion-item__content__alias"
          : undefined,
      attr: colorAttr,
    });

    const description = this.descriptionOnSuggestion.toDisplay(word);
    if (description) {
      base.createDiv({
        cls: "various-complements__suggestion-item__description",
        text: `${description}`,
      });
    }

    el.appendChild(base);

    el.addClass("various-complements__suggestion-item");
    switch (word.type) {
      case "currentFile":
        el.addClass("various-complements__suggestion-item__current-file");
        break;
      case "currentVault":
        el.addClass("various-complements__suggestion-item__current-vault");
        break;
      case "customDictionary":
        el.addClass("various-complements__suggestion-item__custom-dictionary");
        break;
      case "internalLink":
        el.addClass("various-complements__suggestion-item__internal-link");
        if (word.phantom) {
          el.addClass("various-complements__suggestion-item__phantom");
        }
        break;
      case "frontMatter":
        el.addClass("various-complements__suggestion-item__front-matter");
        break;
    }
  }

  constructInternalLinkText(
    word: InternalLinkWord,
    forceWithAlias: boolean,
    option?: {
      preserveFirstLetterCase?: boolean;
    },
  ): string {
    const query = word.query;
    const preserveFirstLetterCase = Boolean(
      option?.preserveFirstLetterCase && query,
    );
    const applyQueryFirstLetterCaseIfNeeded = (value: string): string =>
      preserveFirstLetterCase
        ? applyQueryFirstLetterCase(value, query ?? "")
        : value;

    // With aliases
    if (
      (this.settings.suggestInternalLinkWithAlias || forceWithAlias) &&
      word.aliasMeta
    ) {
      const optimized = this.appHelper.optimizeMarkdownLinkText(
        word.aliasMeta.origin,
      );
      if (!optimized) {
        const displayed = applyQueryFirstLetterCaseIfNeeded(word.value);
        return this.appHelper.useWikiLinks
          ? `[[${word.aliasMeta.origin}|${displayed}]]`
          : `[${displayed}](${encodeSpace(word.aliasMeta.origin)}.md)`;
      }
      const { link } = optimized;
      const displayed = applyQueryFirstLetterCaseIfNeeded(word.value);
      return this.appHelper.useWikiLinks
        ? `[[${link}|${displayed}]]`
        : `[${displayed}](${encodeSpace(link)}.md)`;
    }

    const pattern = this.settings
      .insertAliasTransformedFromDisplayedInternalLink.enabled
      ? new RegExp(
          this.settings.insertAliasTransformedFromDisplayedInternalLink
            .beforeRegExp,
        )
      : null;
    const match = (value: string) =>
      pattern ? Boolean(value.match(pattern)) : false;
    const replaceByPattern = (value: string) =>
      pattern
        ? value.replace(
            pattern,
            this.settings.insertAliasTransformedFromDisplayedInternalLink.after,
          )
        : value;

    const { displayed, link } = this.appHelper.optimizeMarkdownLinkText(
      word.phantom ? word.value : word.createdPath,
    )!;
    if (
      this.appHelper.newLinkFormat === "shortest" &&
      displayed.includes("/")
    ) {
      const alias = applyQueryFirstLetterCaseIfNeeded(word.value);
      return this.appHelper.useWikiLinks
        ? `[[${link}|${alias}]]`
        : `[${alias}](${encodeSpace(link)}.md)`;
    }

    if (this.appHelper.useWikiLinks) {
      if (match(link)) {
        const alias = applyQueryFirstLetterCaseIfNeeded(replaceByPattern(link));
        return `[[${link}|${alias}]]`;
      }

      const alias = applyQueryFirstLetterCaseIfNeeded(displayed);
      return alias !== link ? `[[${link}|${alias}]]` : `[[${link}]]`;
    }

    const displayedText = match(displayed)
      ? replaceByPattern(displayed)
      : displayed;
    const alias = applyQueryFirstLetterCaseIfNeeded(displayedText);
    return `[${alias}](${encodeSpace(link)}.md)`;
  }

  selectSuggestion(word: Word): void {
    this.completionMode = this.matchStrategy.name;

    let forceWithAlias = false;
    let context = this.context;
    if (!context) {
      context = this.spareEditorSuggestContext;
      this.spareEditorSuggestContext = null;
      forceWithAlias = true;
    }
    if (!context) {
      return;
    }

    let insertedText = word.value;
    if (word.type === "internalLink") {
      insertedText = this.constructInternalLinkText(word, forceWithAlias, {
        preserveFirstLetterCase:
          this.settings.preserveFirstLetterCaseOnInternalLink,
      });
    }

    if (word.type === "frontMatter") {
      if (isInternalLink(insertedText)) {
        insertedText = `"${insertedText}"`;
      }
      if (this.settings.insertCommaAfterFrontMatterCompletion) {
        insertedText = `${insertedText}, `;
      }
    } else {
      if (
        this.settings.insertSpaceAfterCompletion &&
        !(word.type === "customDictionary" && word.ignoreSpaceAfterCompletion)
      ) {
        insertedText = `${insertedText} `;
      }
    }

    let positionToMove = -1;

    if (word.type === "customDictionary") {
      if (word.insertedText) {
        insertedText = word.insertedText;
      }

      const caret = word.caretSymbol;
      if (caret) {
        positionToMove = insertedText.indexOf(caret);
        insertedText = insertedText.replace(caret, "");
      }
    }

    const editor = context.editor;
    insertWithIsolatedUndoStep(
      editor,
      insertedText,
      {
        ...context.start,
        ch: this.contextStartCh + (word.offset ?? 0),
      },
      context.end,
    );

    if (positionToMove !== -1) {
      editor.setCursor(
        editor.offsetToPos(
          editor.posToOffset(editor.getCursor()) -
            insertedText.length +
            positionToMove,
        ),
      );
    }

    // The workaround of strange behavior for that cursor doesn't move after completion only if it doesn't input any word.
    if (this.appHelper.equalsAsEditorPosition(context.start, context.end)) {
      editor.setCursor(
        editor.offsetToPos(
          editor.posToOffset(editor.getCursor()) + insertedText.length,
        ),
      );
    }

    this.selectionHistoryStorage?.increment(word as HitWord);
    if (this.settings.showLogAboutPerformanceInConsole) {
      console.log("--- history ---");
      console.log(this.selectionHistoryStorage?.data);
    }

    this.close();
    this.debounceClose();
  }

  private showDebugLog(toMessage: () => string) {
    if (this.settings.showLogAboutPerformanceInConsole) {
      console.log(toMessage());
    }
  }

  setSelectionLock(lock: boolean) {
    this.selectionLock = lock;
    const lockClass = "various-complements__selection-lock";

    const body = document.querySelector("body")!;
    if (lock) {
      body.addClass(lockClass);
    } else {
      body.removeClass(lockClass);
    }
  }
}
