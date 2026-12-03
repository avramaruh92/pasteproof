export interface BlockOptions {
    /** The command as typed (already scrubbed). */
    command: string;
    /** The output (already scrubbed and cut). */
    output: string;
    /** Exit code; null when unknown. */
    exitCode: number | null;
    /** Signal name when the command was killed, such as SIGINT. */
    signal?: string | null;
}
/** Remove terminal escape codes, and keep only what a carriage return left visible. */
export declare function stripAnsi(text: string): string;
/** A fence longer than any run of backticks inside the text. */
export declare function fenceFor(text: string): string;
/** Quote one argument for display, the way a POSIX shell would read it back. */
export declare function shellQuote(arg: string): string;
export interface CutResult {
    text: string;
    cut: number;
}
/**
 * Keep the first third and the last two thirds of maxLines (errors usually sit
 * at the end), with a marker where lines were cut. maxLines 0 keeps everything.
 */
export declare function cutLines(text: string, maxLines: number): CutResult;
/** The Markdown block: one console fence with the command and output, then the exit code. */
export declare function formatBlock(opts: BlockOptions): string;
