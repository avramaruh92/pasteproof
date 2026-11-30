#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Scrubber } from "./scrub.ts";
import { check, fix, RULES } from "./check.ts";

// pasteproof-ignore-start (help text examples)
const HELP = `pasteproof: paste safely, both ways.

Usage
  pasteproof scrub [files...]   Replace IPs, hosts, emails, home paths and tokens
                                with placeholders; prints the result
  pasteproof check [files...]   Flag paste hazards in shell commands
  (no files: reads stdin)

scrub options
  --check             Print findings instead of text; exit 1 if any (CI, pre-commit)
  --deny <a,b>        Extra words to replace (names, domains); repeatable
  --deny-file <path>  One word per line (default: ~/.config/pasteproof/deny.txt)
  --keep <a,b>        Values to leave as they are; repeatable
  --map               Print placeholder = original to stderr (stays local)

check options
  --fix               Repair quotes, dashes, odd spaces and invisible characters;
                      prints the fixed text, reports the rest to stderr
  --max-line <n>      Longest safe line (default 1024)
  --rules             List the rules

Common
  -q, --quiet         No summary line
  -h, --help          Show this help
  -v, --version       Show the version

Examples
  pbpaste | npx pasteproof scrub | pbcopy
  docker compose logs app | npx pasteproof scrub --deny myname,mydomain.com
  git ls-files -z | xargs -0 npx pasteproof scrub --check
  pbpaste | npx pasteproof check --fix | pbcopy
`;
// pasteproof-ignore-end

interface Input {
  name: string;
  text: string;
}

function version(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    return String(pkg.version);
  } catch {
    return "unknown";
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function readInputs(files: string[]): Promise<Input[] | null> {
  if (files.length === 0) {
    if (process.stdin.isTTY) return null;
    return [{ name: "stdin", text: await readStdin() }];
  }
  const inputs: Input[] = [];
  for (const file of files) {
    const buf = readFileSync(file === "-" ? 0 : file);
    // Skip binary files (images, archives) when scanning a whole repo.
    if (buf.subarray(0, 8000).includes(0)) continue;
    inputs.push({ name: file === "-" ? "stdin" : file, text: buf.toString("utf8") });
  }
  return inputs;
}

function list(values: string[] | undefined): string[] {
  return (values ?? []).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
}

function readWordFile(path: string): string[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

function configFile(name: string): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "pasteproof", name);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

async function runScrub(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      check: { type: "boolean" },
      deny: { type: "string", multiple: true },
      "deny-file": { type: "string" },
      keep: { type: "string", multiple: true },
      map: { type: "boolean" },
      quiet: { type: "boolean", short: "q" },
    },
  });

  const deny = list(values.deny);
  const denyFile = values["deny-file"] ?? (existsSync(configFile("deny.txt")) ? configFile("deny.txt") : undefined);
  if (denyFile) deny.push(...readWordFile(denyFile));
  const keep = list(values.keep);
  if (existsSync(configFile("keep.txt"))) keep.push(...readWordFile(configFile("keep.txt")));

  const inputs = await readInputs(positionals);
  if (!inputs) {
    process.stderr.write(HELP);
    return 2;
  }

  const scrubber = new Scrubber({ deny, keep });
  let total = 0;
  let filesWithFindings = 0;
  for (const input of inputs) {
    const result = scrubber.scrub(input.text);
    total += result.findings.length;
    if (values.check) {
      if (result.findings.length > 0) filesWithFindings++;
      // Never print the matched value: CI logs are public too.
      for (const f of result.findings) {
        process.stdout.write(`${input.name}:${f.line}:${f.column} ${f.kind} (would be ${f.placeholder})\n`);
      }
    } else {
      process.stdout.write(result.text);
    }
  }

  if (values.map) {
    for (const e of scrubber.mapping()) process.stderr.write(`${e.placeholder} = ${e.original}\n`);
  }
  if (!values.quiet) {
    if (values.check) {
      process.stderr.write(
        total === 0
          ? `pasteproof: clean (${plural(inputs.length, "input")})\n`
          : `pasteproof: ${plural(total, "finding")} in ${plural(filesWithFindings, "input")}\n`,
      );
    } else if (total > 0) {
      process.stderr.write(`pasteproof: replaced ${plural(total, "value")}\n`);
    }
  }
  return values.check && total > 0 ? 1 : 0;
}

async function runCheck(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      fix: { type: "boolean" },
      "max-line": { type: "string" },
      rules: { type: "boolean" },
      quiet: { type: "boolean", short: "q" },
    },
  });

  if (values.rules) {
    for (const [id, text] of Object.entries(RULES)) process.stdout.write(`${id.padEnd(20)} ${text}\n`);
    return 0;
  }

  const maxLineLength = values["max-line"] ? Number(values["max-line"]) : undefined;
  if (maxLineLength !== undefined && !(maxLineLength > 0)) {
    process.stderr.write("pasteproof: --max-line needs a positive number\n");
    return 2;
  }

  const inputs = await readInputs(positionals);
  if (!inputs) {
    process.stderr.write(HELP);
    return 2;
  }

  // With --fix the fixed text goes to stdout, so findings go to stderr.
  const report = values.fix ? process.stderr : process.stdout;
  let remaining = 0;
  let fixedTotal = 0;
  for (const input of inputs) {
    let text = input.text;
    if (values.fix) {
      const fixed = fix(text);
      fixedTotal += fixed.fixed;
      text = fixed.text;
      process.stdout.write(text);
    }
    for (const f of check(text, { maxLineLength })) {
      remaining++;
      report.write(`${input.name}:${f.line}:${f.column} ${f.severity} ${f.rule}: ${f.message}\n`);
    }
  }

  if (!values.quiet) {
    const parts: string[] = [];
    if (values.fix) parts.push(`fixed ${plural(fixedTotal, "character")}`);
    parts.push(remaining === 0 ? "no hazards" : `${plural(remaining, "hazard")}${values.fix ? " left" : ""}`);
    process.stderr.write(`pasteproof: ${parts.join(", ")}\n`);
  }
  return remaining > 0 ? 1 : 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "-v" || command === "--version") {
    process.stdout.write(version() + "\n");
    return 0;
  }
  if (!command || command === "-h" || command === "--help" || command === "help") {
    process.stdout.write(HELP);
    return command ? 0 : 2;
  }
  if (rest.includes("-h") || rest.includes("--help")) {
    process.stdout.write(HELP);
    return 0;
  }
  if (command === "scrub") return runScrub(rest);
  if (command === "check") return runCheck(rest);
  process.stderr.write(`pasteproof: unknown command "${command}". Try scrub or check.\n`);
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`pasteproof: ${message}\n`);
    process.exitCode = 2;
  },
);
