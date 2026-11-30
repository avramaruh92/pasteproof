export type Severity = "error" | "warning";
export type RuleId = "smart-quote" | "unicode-dash" | "unicode-space" | "invisible" | "non-ascii" | "long-line" | "heredoc" | "heredoc-unclosed" | "hidden-sudo" | "hidden-rm-rf" | "pipe-to-shell" | "hidden-pipe-failure" | "cron-day-or";
export interface CheckFinding {
    rule: RuleId;
    severity: Severity;
    line: number;
    column: number;
    message: string;
    fixable: boolean;
}
export interface CheckOptions {
    /** Longest safe line, in characters. Default 1024 (the macOS terminal input limit). */
    maxLineLength?: number;
}
export declare const RULES: Record<RuleId, string>;
/** Repair the safe cases: quotes, dashes, odd spaces, invisible characters. */
export declare function fix(text: string): {
    text: string;
    fixed: number;
};
/** Find paste hazards in a command or script. */
export declare function check(text: string, options?: CheckOptions): CheckFinding[];
