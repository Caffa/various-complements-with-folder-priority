import type { FolderProximityScore } from "./FolderProximity";
export type WordType =
  | "currentFile"
  | "currentVault"
  | "customDictionary"
  | "internalLink"
  | "frontMatter";

export interface DefaultWord {
  value: string;
  description?: string;
  aliases?: string[];
  type: WordType;
  createdPath: string;
  // Add after judge
  offset?: number;
  hit?: string;
  fuzzy?: boolean;
  query?: string;
  valueForHistory?: string; // prioritize this value for history
}
export interface CurrentFileWord extends DefaultWord {
  type: "currentFile";
}
export interface CurrentVaultWord extends DefaultWord {
  type: "currentVault";
}
export interface CustomDictionaryWord extends DefaultWord {
  type: "customDictionary";
  caretSymbol?: string;
  /** Use for inserting instead of value **/
  insertedText?: string;
  /** If true, ignore `Insert space after completion` option **/
  ignoreSpaceAfterCompletion?: boolean;
}
export interface InternalLinkWord extends DefaultWord {
  type: "internalLink";
  phantom?: boolean;
  aliasMeta?: {
    // path
    origin: string;
  };
  fileTier?: boolean;
  folderProximity?: FolderProximityScore;
  linkRank?: number;
  _rankPrecomputed?: boolean;
  /** MAX offset of the current file's link pointing at this word. */
  lastLinkOffset?: number;
  /** Link-count of this word's target/name within the current file. */
  fileTierFrequency?: number;
}
export interface FrontMatterWord extends DefaultWord {
  type: "frontMatter";
  key: string;
}

export type Word =
  | CurrentFileWord
  | CurrentVaultWord
  | CustomDictionaryWord
  | InternalLinkWord
  | FrontMatterWord;

export class WordTypeMeta {
  private static readonly _values: WordTypeMeta[] = [];
  private static readonly _dict: { [type: string]: WordTypeMeta } = {};

  static readonly FRONT_MATTER = new WordTypeMeta(
    "frontMatter",
    100,
    "frontMatter",
  );
  static readonly INTERNAL_LINK = new WordTypeMeta(
    "internalLink",
    90,
    "internalLink",
  );
  static readonly CUSTOM_DICTIONARY = new WordTypeMeta(
    "customDictionary",
    80,
    "suggestion",
  );
  static readonly CURRENT_FILE = new WordTypeMeta(
    "currentFile",
    70,
    "suggestion",
  );
  static readonly CURRENT_VAULT = new WordTypeMeta(
    "currentVault",
    60,
    "suggestion",
  );

  private constructor(
    readonly type: WordType,
    readonly priority: number,
    readonly group: "frontMatter" | "internalLink" | "suggestion",
  ) {
    WordTypeMeta._values.push(this);
    WordTypeMeta._dict[type] = this;
  }

  static of(type: WordType): WordTypeMeta {
    const meta = WordTypeMeta._dict[type];
    if (!meta) {
      // Fallback: should not happen if all WordType values are registered
      return WordTypeMeta.CURRENT_VAULT;
    }
    return meta;
  }

  static values(): WordTypeMeta[] {
    return WordTypeMeta._values;
  }
}
