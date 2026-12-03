// Turns a command and its output into a paste-ready Markdown block.
// Pure functions only, no Node APIs, so the browser page can use them too.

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

// CSI (colours, cursor moves), OSC (titles, links) and two-byte ESC sequences.
const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/** Remove terminal escape codes, and keep only what a carriage return left visible. */
export function stripAnsi(text: string): string {
  return text
    .replace(ANSI_RE, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      // Progress bars redraw the line with \r: the last version is what the screen showed.
      const parts = line.split("\r");
      return parts[parts.length - 1]!;
    })
    .join("\n");
}

/** A fence longer than any run of backticks inside the text. */
export function fenceFor(text: string): string {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

/** Quote one argument for display, the way a POSIX shell would read it back. */
export function shellQuote(arg: string): string {
  if (arg === "") return "''";
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
  return "'" + arg.replace(/'/g, "'\\''") + "'";
}

export interface CutResult {
  text: string;
  cut: number;
}

/**
 * Keep the first third and the last two thirds of maxLines (errors usually sit
 * at the end), with a marker where lines were cut. maxLines 0 keeps everything.
 */
export function cutLines(text: string, maxLines: number): CutResult {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (maxLines <= 0 || lines.length <= maxLines) return { text: lines.join("\n"), cut: 0 };
  const head = Math.floor(maxLines / 3);
  const tail = maxLines - head;
  const cut = lines.length - head - tail;
  return {
    text: [...lines.slice(0, head), `[... ${cut} lines cut ...]`, ...lines.slice(lines.length - tail)].join("\n"),
    cut,
  };
}

/** The Markdown block: one console fence with the command and output, then the exit code. */
export function formatBlock(opts: BlockOptions): string {
  const output = opts.output.replace(/\n+$/, "");
  const body = output ? `$ ${opts.command}\n${output}` : `$ ${opts.command}`;
  const fence = fenceFor(body);
  let exit = opts.exitCode === null ? "unknown" : String(opts.exitCode);
  if (opts.signal) exit += ` (${opts.signal})`;
  return `${fence}console\n${body}\n${fence}\nExit code: ${exit}\n`;
}
