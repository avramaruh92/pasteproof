export interface RunResult {
    /** Merged output in arrival order (stderr left out with includeStderr false). */
    output: string;
    exitCode: number;
    signal: string | null;
    /** Set when the command could not start: ENOENT, EACCES, ... */
    error?: string;
}
export interface RunOptions {
    shell: boolean;
    includeStderr: boolean;
    /** Where the command's stdout is echoed live. */
    live: NodeJS.WritableStream;
}
/** Run without a shell by default: the arguments reach the program as typed. */
export declare function runCommand(argv: string[], opts: RunOptions): Promise<RunResult>;
export type ClipboardMethod = {
    kind: "tool";
    name: string;
    file: string;
    args: string[];
} | {
    kind: "osc52";
};
/** Clipboard methods to try, in order. Over SSH a local tool would fill the server's clipboard, so only OSC 52. */
export declare function clipboardPlan(platform: string, env: Record<string, string | undefined>): ClipboardMethod[];
/** Terminals cap OSC 52 differently (VTE 4 KB, iTerm2 about 1 MB); stay well inside the common ones. */
export declare const OSC52_MAX_BYTES = 100000;
export declare function osc52Sequence(text: string, tmux: boolean): string;
export interface CopyResult {
    method: string | null;
    note?: string;
}
/** Copy text with the first method that works; method null means print it instead. */
export declare function copyToClipboard(text: string, env?: Record<string, string | undefined>): CopyResult;
