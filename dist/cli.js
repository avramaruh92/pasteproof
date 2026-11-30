#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Scrubber } from "./scrub.js";
import { check, fix, RULES } from "./check.js";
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
  Env PASTEPROOF_DENY and PASTEPROOF_KEEP add comma-separated words too

check options
  --fix               Repair quotes, dashes, odd spaces and invisible characters;
                      prints the fixed text, reports the rest to stderr
  --max-line <n>      Longest safe line (default 1024)
  --rules             List the rules

Common
  --format <f>        text (default) or github (annotations in Actions)
  -q, --quiet         No summary line
  -h, --help          Show this help
  -v, --version       Show the version

Examples
  pbpaste | npx pasteproof scrub | pbcopy
  docker compose logs app | npx pasteproof scrub --deny myname,mydomain.com
  git ls-files -z | xargs -0 npx pasteproof scrub --check
  pbpaste | npx pasteproof check --fix | pbcopy
`;
function version() {
    try {
        const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
        return String(pkg.version);
    }
    catch {
        return "unknown";
    }
}
async function readStdin() {
    const chunks = [];
    for await (const chunk of process.stdin)
        chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
}
async function readInputs(files) {
    if (files.length === 0) {
        if (process.stdin.isTTY)
            return null;
        return [{ name: "stdin", text: await readStdin() }];
    }
    const inputs = [];
    for (const file of files) {
        const buf = readFileSync(file === "-" ? 0 : file);
        // Skip binary files (images, archives) when scanning a whole repo.
        if (buf.subarray(0, 8000).includes(0))
            continue;
        inputs.push({ name: file === "-" ? "stdin" : file, text: buf.toString("utf8") });
    }
    return inputs;
}
function list(values) {
    return (values ?? []).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
}
function readWordFile(path) {
    return readFileSync(path, "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"));
}
function configFile(name) {
    const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    return join(base, "pasteproof", name);
}
function plural(n, word) {
    return `${n} ${word}${n === 1 ? "" : "s"}`;
}
function parseFormat(value) {
    if (value === undefined || value === "text")
        return "text";
    if (value === "github")
        return "github";
    return null;
}
function badFormat() {
    process.stderr.write("pasteproof: --format is text or github\n");
    return 2;
}
// GitHub Actions workflow command: shows the finding on the PR diff.
function annotation(level, file, line, col, title, message) {
    const prop = (v) => v.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/:/g, "%3A").replace(/,/g, "%2C");
    const data = message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    return `::${level} file=${prop(file)},line=${line},col=${col},title=${prop(title)}::${data}\n`;
}
async function runScrub(args) {
    const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
            check: { type: "boolean" },
            deny: { type: "string", multiple: true },
            "deny-file": { type: "string" },
            keep: { type: "string", multiple: true },
            map: { type: "boolean" },
            format: { type: "string" },
            quiet: { type: "boolean", short: "q" },
        },
    });
    const format = parseFormat(values.format);
    if (!format)
        return badFormat();
    // Env vars let CI pass a deny list from a secret.
    const deny = [...list(values.deny), ...list([process.env.PASTEPROOF_DENY ?? ""])];
    const denyFile = values["deny-file"] ?? (existsSync(configFile("deny.txt")) ? configFile("deny.txt") : undefined);
    if (denyFile)
        deny.push(...readWordFile(denyFile));
    const keep = [...list(values.keep), ...list([process.env.PASTEPROOF_KEEP ?? ""])];
    if (existsSync(configFile("keep.txt")))
        keep.push(...readWordFile(configFile("keep.txt")));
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
            if (result.findings.length > 0)
                filesWithFindings++;
            // Never print the matched value: CI logs are public too.
            for (const f of result.findings) {
                const message = `${f.kind} (would be ${f.placeholder})`;
                process.stdout.write(format === "github"
                    ? annotation("error", input.name, f.line, f.column, "pasteproof scrub", message)
                    : `${input.name}:${f.line}:${f.column} ${message}\n`);
            }
        }
        else {
            process.stdout.write(result.text);
        }
    }
    if (values.map) {
        for (const e of scrubber.mapping())
            process.stderr.write(`${e.placeholder} = ${e.original}\n`);
    }
    if (!values.quiet) {
        if (values.check) {
            process.stderr.write(total === 0
                ? `pasteproof: clean (${plural(inputs.length, "input")})\n`
                : `pasteproof: ${plural(total, "finding")} in ${plural(filesWithFindings, "input")}\n`);
        }
        else if (total > 0) {
            process.stderr.write(`pasteproof: replaced ${plural(total, "value")}\n`);
        }
    }
    return values.check && total > 0 ? 1 : 0;
}
async function runCheck(args) {
    const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
            fix: { type: "boolean" },
            "max-line": { type: "string" },
            format: { type: "string" },
            rules: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
        },
    });
    if (values.rules) {
        for (const [id, text] of Object.entries(RULES))
            process.stdout.write(`${id.padEnd(20)} ${text}\n`);
        return 0;
    }
    const format = parseFormat(values.format);
    if (!format)
        return badFormat();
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
            report.write(format === "github"
                ? annotation(f.severity, input.name, f.line, f.column, `pasteproof ${f.rule}`, f.message)
                : `${input.name}:${f.line}:${f.column} ${f.severity} ${f.rule}: ${f.message}\n`);
        }
    }
    if (!values.quiet) {
        const parts = [];
        if (values.fix)
            parts.push(`fixed ${plural(fixedTotal, "character")}`);
        parts.push(remaining === 0 ? "no hazards" : `${plural(remaining, "hazard")}${values.fix ? " left" : ""}`);
        process.stderr.write(`pasteproof: ${parts.join(", ")}\n`);
    }
    return remaining > 0 ? 1 : 0;
}
async function main(argv) {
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
    if (command === "scrub")
        return runScrub(rest);
    if (command === "check")
        return runCheck(rest);
    process.stderr.write(`pasteproof: unknown command "${command}". Try scrub or check.\n`);
    return 2;
}
main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
}, (err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`pasteproof: ${message}\n`);
    process.exitCode = 2;
});
