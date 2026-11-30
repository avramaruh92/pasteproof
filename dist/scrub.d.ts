export type Kind = "PRIVATE" | "TOKEN" | "EMAIL" | "TAILNET" | "MAC" | "IP" | "USER" | "HOST";
export declare const KINDS: readonly Kind[];
export interface ScrubOptions {
    /** Words or names to always replace (case-insensitive, whole word). */
    deny?: string[];
    /** Values to never replace (case-insensitive, exact). */
    keep?: string[];
}
export interface ScrubFinding {
    kind: Kind;
    placeholder: string;
    /** Offset in the input text. */
    index: number;
    length: number;
    line: number;
    column: number;
}
export interface ScrubResult {
    text: string;
    findings: ScrubFinding[];
}
export interface MappingEntry {
    kind: Kind;
    placeholder: string;
    original: string;
}
export declare class Scrubber {
    private readonly deny;
    private readonly keep;
    private readonly values;
    private readonly originals;
    private readonly counters;
    private readonly learnedUsers;
    private readonly learnedHosts;
    constructor(options?: ScrubOptions);
    scrub(text: string): ScrubResult;
    /** Placeholder to original value, in order of first use. */
    mapping(): MappingEntry[];
    private bumpCountersPast;
    private placeholderFor;
    private kept;
    private collect;
}
/**
 * Ranges a scan should skip: any line holding "pasteproof-ignore", and
 * blocks between "pasteproof-ignore-start" and "pasteproof-ignore-end".
 */
export declare function ignoredRanges(text: string): Array<[number, number]>;
/** Scrub one text with a fresh placeholder map. */
export declare function scrub(text: string, options?: ScrubOptions): ScrubResult;
