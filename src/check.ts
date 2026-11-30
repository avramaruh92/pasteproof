// The check engine: flags paste hazards in shell commands copied from chats,
// blogs and docs. Pure functions only, no Node APIs.

import { codePoint } from "./text.ts";

export type Severity = "error" | "warning";

export type RuleId =
  | "smart-quote"
  | "unicode-dash"
  | "unicode-space"
  | "invisible"
  | "non-ascii"
  | "long-line"
  | "heredoc"
  | "heredoc-unclosed"
  | "hidden-sudo"
  | "hidden-rm-rf"
  | "pipe-to-shell"
  | "hidden-pipe-failure"
  | "cron-day-or";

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

export const RULES: Record<RuleId, string> = {
  "smart-quote": "Curly quotes the shell does not treat as quotes",
  "unicode-dash": "En and em dashes that look like - or -- but are not",
  "unicode-space": "Non-breaking and other Unicode spaces",
  "invisible": "Zero-width and bidirectional control characters",
  "non-ascii": "Other non-ASCII characters",
  "long-line": "Lines long enough for a terminal to cut",
  "heredoc": "Heredocs, which misbehave when pasted",
  "heredoc-unclosed": "Heredocs whose end marker is missing or indented",
  "hidden-sudo": "sudo inside a multi-line paste",
  "hidden-rm-rf": "rm -rf inside a multi-line paste",
  "pipe-to-shell": "Downloads piped straight into a shell",
  "hidden-pipe-failure": "Pipelines whose last command hides a failure",
  "cron-day-or": "Cron lines with both day-of-month and day-of-week set",
};

const QUOTES: Record<string, string> = {
  "\u2018": "'", "\u2019": "'", "\u201A": "'", "\u201B": "'", "\u2032": "'",
  "\u201C": '"', "\u201D": '"', "\u201E": '"', "\u201F": '"', "\u2033": '"',
  "\u00AB": '"', "\u00BB": '"',
};
// An em dash is almost always an autocorrected "--".
const DASHES: Record<string, string> = {
  "\u2014": "--", "\u2015": "--",
  "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2212": "-",
};
const SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/;
const INVISIBLE = /[\u200B-\u200F\u2060-\u2064\uFEFF\u00AD\u202A-\u202E\u2066-\u2069]/;

const FIX_RE = /[\u2018\u2019\u201A\u201B\u2032\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB\u2010-\u2015\u2212\u00A0\u2000-\u200A\u202F\u205F\u3000\u200B-\u200F\u2060-\u2064\uFEFF\u00AD\u202A-\u202E\u2066-\u2069]/g;

function replacementFor(ch: string): string {
  if (ch in QUOTES) return QUOTES[ch]!;
  if (ch in DASHES) return DASHES[ch]!;
  if (SPACES.test(ch)) return " ";
  return "";
}

/** Repair the safe cases: quotes, dashes, odd spaces, invisible characters. */
export function fix(text: string): { text: string; fixed: number } {
  let fixed = 0;
  const out = text.replace(FIX_RE, (ch) => {
    fixed++;
    return replacementFor(ch);
  });
  return { text: out, fixed };
}

// Commands that always succeed, so a pipeline ending in one hides failures.
const SINKS = new Set([
  "pbcopy", "xclip", "xsel", "wl-copy", "clip", "clip.exe", "tee", "less",
  "more", "head", "tail", "sort", "uniq", "wc", "column",
]);

const COMMAND_START = String.raw`(?:^|[;&|(]\s*|\$\(\s*|\bthen\s+|\bdo\s+|\bxargs\s+)`;
const SUDO_RE = new RegExp(COMMAND_START + String.raw`sudo\b`);
const RM_RE = new RegExp(COMMAND_START + String.raw`(?:sudo\s+(?:-\S+\s+)*)?rm((?:\s+-{1,2}[\w-]+)+)`);
const PIPE_SHELL_RE = /\b(?:curl|wget|fetch|iwr|irm)\b[^|\n]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:env\s+(?:\S+=\S*\s+)*)?(?:ba|z|da|k|fi|c|tc)?sh\b|\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|\n]*\|\s*(?:iex|Invoke-Expression)\b/i;
const HEREDOC_RE = /(?<!<)<<(-?)[ \t]*(["']?)([A-Za-z_][\w]*)\2/g;

const CRON_MINUTE = /^[\d*/,-]+$/;
const CRON_DAY = /^[\d*/,?LW-]+$/;
const CRON_MONTH = /^(?:[\d*/,-]+|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:[-,][a-z]{3})*)$/i;
const CRON_DOW = /^(?:[\d*/,?#L-]+|(?:sun|mon|tue|wed|thu|fri|sat)(?:[-,][a-z]{3})*)$/i;

function isComment(line: string): boolean {
  return /^\s*#/.test(line);
}

/** Find paste hazards in a command or script. */
export function check(text: string, options: CheckOptions = {}): CheckFinding[] {
  const maxLine = options.maxLineLength ?? 1024;
  const findings: CheckFinding[] = [];
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const add = (rule: RuleId, severity: Severity, line: number, column: number, message: string, fixable = false) =>
    findings.push({ rule, severity, line, column, message, fixable });

  const codeLines = lines.filter((l) => l.trim() !== "" && !isComment(l));
  const multiLine = codeLines.length >= 2;
  const hasPipefail = /\bpipefail\b/.test(text);

  lines.forEach((line, i) => {
    const n = i + 1;

    // Characters.
    let nonAscii = 0;
    let firstNonAscii = 0;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c]!;
      const code = ch.charCodeAt(0);
      if (code < 0x80) continue;
      const col = c + 1;
      if (ch in QUOTES) add("smart-quote", "error", n, col, `curly quote ${ch} (${codePoint(ch)}), the shell needs ${QUOTES[ch]}`, true);
      else if (ch in DASHES) add("unicode-dash", "error", n, col, `${codePoint(ch)} dash looks like ${DASHES[ch]} but is not`, true);
      else if (SPACES.test(ch)) add("unicode-space", "error", n, col, `${codePoint(ch)} space, not a plain space`, true);
      else if (INVISIBLE.test(ch)) add("invisible", "error", n, col, `invisible character ${codePoint(ch)}`, true);
      else {
        if (nonAscii === 0) firstNonAscii = col;
        nonAscii++;
        // Skip the low half of a surrogate pair.
        if (code >= 0xd800 && code <= 0xdbff) c++;
      }
    }
    if (nonAscii > 0) {
      add("non-ascii", "warning", n, firstNonAscii, nonAscii === 1 ? "non-ASCII character" : `${nonAscii} non-ASCII characters`);
    }

    if (line.length > maxLine) {
      add("long-line", "warning", n, maxLine + 1, `line is ${line.length} characters; terminals can cut pasted lines past ${maxLine}, run it from a file`);
    }

    if (isComment(line)) return;

    // Heredocs.
    for (const m of line.matchAll(HEREDOC_RE)) {
      const dash = m[1] === "-";
      const word = m[3]!;
      add("heredoc", "warning", n, m.index + 1, `heredoc <<${m[2]}${word}${m[2]}: pasted into a terminal it can hang or run early; save it as a script`);
      const rest = lines.slice(i + 1);
      const exact = rest.some((l) => (dash ? l.replace(/^\t+/, "") : l) === word);
      if (!exact) {
        const indented = rest.some((l) => l.trim() === word);
        add(
          "heredoc-unclosed",
          "error",
          n,
          m.index + 1,
          indented
            ? `end marker ${word} is indented; with <<${dash ? "-" : ""} it must start the line${dash ? " (tabs only)" : ""}`
            : `end marker ${word} never appears; the shell will wait for it`,
        );
      }
    }

    if (multiLine) {
      const sudo = SUDO_RE.exec(line);
      if (sudo) add("hidden-sudo", "warning", n, line.indexOf("sudo", sudo.index) + 1, "sudo inside a multi-line paste: read every line before you run it");
      const rm = RM_RE.exec(line);
      if (rm) {
        const flags = rm[1]!;
        const recursive = /\s-[a-zA-Z]*[rR]|--recursive\b/.test(flags);
        const force = /\s-[a-zA-Z]*f|--force\b/.test(flags);
        if (recursive && force) add("hidden-rm-rf", "warning", n, line.indexOf("rm", rm.index) + 1, "rm -rf inside a multi-line paste: check the path before you run it");
      }
    }

    const pipeShell = PIPE_SHELL_RE.exec(line);
    if (pipeShell) add("pipe-to-shell", "warning", n, pipeShell.index + 1, "download piped into a shell: it runs whatever the server sends; download, read, then run");

    if (!hasPipefail) {
      const stages = splitPipeline(line);
      if (stages.length >= 2) {
        const last = stages[stages.length - 1]!.trim().split(/\s+/)[0] ?? "";
        const name = last.replace(/^.*\//, "");
        if (SINKS.has(name)) {
          const col = line.lastIndexOf("|") + 1;
          add("hidden-pipe-failure", "warning", n, col, `the exit status comes from ${name}; a failure earlier in the pipeline is hidden. Add set -o pipefail`);
        }
      }
    }

    const cron = cronDays(line);
    if (cron) {
      add("cron-day-or", "warning", n, 1, `cron runs when day-of-month (${cron.dom}) OR day-of-week (${cron.dow}) matches, not both; set one of them to *`);
    }
  });

  return findings.sort((a, b) => a.line - b.line || a.column - b.column);
}

/** Split a line on single pipes, ignoring || and pipes inside quotes. */
function splitPipeline(line: string): string[] {
  const stages: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]!))) break;
    if (ch === "|") {
      if (line[i + 1] === "|") {
        // || runs the next command on failure: a separator, not a pipe.
        stages.length = 0;
        cur = "";
        i++;
        continue;
      }
      if (line[i + 1] === "&") i++;
      if (line[i - 1] === ">") {
        cur += ch;
        continue;
      }
      stages.push(cur);
      cur = "";
      continue;
    }
    if (ch === ";" || (ch === "&" && line[i + 1] === "&")) {
      if (stages.length > 0) break;
      cur = "";
      if (ch === "&") i++;
      continue;
    }
    cur += ch;
  }
  if (stages.length > 0) stages.push(cur);
  return stages;
}

function cronDays(line: string): { dom: string; dow: string } | null {
  const t = line.trim().split(/\s+/);
  if (t.length < 6) return null;
  const [min, hour, dom, mon, dow] = t as [string, string, string, string, string];
  if (!CRON_MINUTE.test(min) || !CRON_MINUTE.test(hour) || !CRON_DAY.test(dom) || !CRON_MONTH.test(mon) || !CRON_DOW.test(dow)) {
    return null;
  }
  // Classic cron ORs the two day fields unless one starts with * (or ? in some crons).
  const restricted = (f: string) => !f.startsWith("*") && !f.startsWith("?");
  return restricted(dom) && restricted(dow) ? { dom, dow } : null;
}
