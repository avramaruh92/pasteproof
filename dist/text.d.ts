/** Offsets where each line starts, for turning an index into line:column. */
export declare function lineStarts(text: string): number[];
/** 1-based line and column of an offset. */
export declare function locate(starts: number[], index: number): {
    line: number;
    column: number;
};
export declare function codePoint(ch: string): string;
