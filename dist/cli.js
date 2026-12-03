#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Scrubber } from "./scrub.js";
import { check, fix, RULES } from "./check.js";
import { cutLines, formatBlock, shellQuote, stripAnsi } from "./paste.js";
import { copyToClipboard, runCommand } from "./run.js";
// pasteproof-ignore-start (help text examples)
const HELP = `pasteproof: paste safely, both ways.

Usage
  pasteproof scrub [files...]   Replace IPs, hosts, emails, home paths and tokens
                                with placeholders; prints the result
  pasteproof check [files...]   Flag paste hazards in shell commands
  (no files: reads stdin)
  pasteproof run [options] -- <command> [args...]
                                Run a command, then copy its scrubbed output as a
                                Markdown block, ready to paste into a chat

scrub options
  --check             Print findings instead of text; exit 1 if any (CI, pre-commit)
  --deny <a,b>        Extra words to replace (names, domains); repeatable
  --deny-file <path>  One word per line (default: ~/.config/pasteproof/deny.txt)
  --keep <a,b>        Values to leave as they are; repeatable
  --map               Print placeholder = original to stderr (stays local)
  Env PASTEPROOF_DENY and PASTEPROOF_KEEP add comma-separated words too

run options (and --deny, --deny-file, --keep, --map as in scrub)
  --print             Write the block to stdout instead of the clipboard
  --no-stderr         Leave stderr out of the block (still shown live)
  --shell             Run through sh -c, for pipes and globs: quote the whole command
  --max-lines <n>     Lines to keep: first third and last two thirds (default 300,
                      0 keeps all)
  Exits with the command's own exit code. Clipboard: pbcopy, wl-copy, xclip or
  xsel; over SSH, OSC 52 through your terminal; otherwise the block is printed.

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
  npx pasteproof run -- docker compose ps
  npx pasteproof run --shell -- 'journalctl -u caddy -n 50 | grep -i error'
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
// Deny and keep words from flags, env (CI passes a deny list from a secret) and config files.
function wordLists(values) {
    const deny = [...list(values.deny), ...list([process.env.PASTEPROOF_DENY ?? ""])];
    const denyFile = values["deny-file"] ?? (existsSync(configFile("deny.txt")) ? configFile("deny.txt") : undefined);
    if (denyFile)
        deny.push(...readWordFile(denyFile));
    const keep = [...list(values.keep), ...list([process.env.PASTEPROOF_KEEP ?? ""])];
    if (existsSync(configFile("keep.txt")))
        keep.push(...readWordFile(configFile("keep.txt")));
    return { deny, keep };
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
    const { deny, keep } = wordLists(values);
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
// Options come before the command; everything from "--" or the first
// non-option on belongs to the command, so its own flags are left alone.
function splitRunArgs(args) {
    const takesValue = new Set(["--deny", "--deny-file", "--keep", "--max-lines"]);
    let i = 0;
    while (i < args.length) {
        const a = args[i];
        if (a === "--")
            return { own: args.slice(0, i), command: args.slice(i + 1) };
        if (!a.startsWith("-"))
            break;
        i += takesValue.has(a) ? 2 : 1;
    }
    return { own: args.slice(0, i), command: args.slice(i) };
}
async function runRun(args) {
    const { own, command } = splitRunArgs(args);
    const { values } = parseArgs({
        args: own,
        options: {
            print: { type: "boolean" },
            "no-stderr": { type: "boolean" },
            shell: { type: "boolean" },
            "max-lines": { type: "string" },
            deny: { type: "string", multiple: true },
            "deny-file": { type: "string" },
            keep: { type: "string", multiple: true },
            map: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        process.stdout.write(HELP);
        return 0;
    }
    if (command.length === 0) {
        process.stderr.write("pasteproof: run needs a command, for example: pasteproof run -- docker ps\n");
        return 2;
    }
    const maxLines = values["max-lines"] === undefined ? 300 : Number(values["max-lines"]);
    if (!Number.isInteger(maxLines) || maxLines < 0) {
        process.stderr.write("pasteproof: --max-lines needs a whole number (0 keeps all)\n");
        return 2;
    }
    const { deny, keep } = wordLists(values);
    // With --print the block owns stdout, so the live output goes to stderr.
    const result = await runCommand(command, {
        shell: Boolean(values.shell),
        includeStderr: !values["no-stderr"],
        live: values.print ? process.stderr : process.stdout,
    });
    if (result.error) {
        process.stderr.write(`pasteproof: ${result.error}\n`);
        return result.exitCode;
    }
    const scrubber = new Scrubber({ deny, keep });
    const shown = values.shell ? command.join(" ") : command.map(shellQuote).join(" ");
    const cmd = scrubber.scrub(shown);
    const cut = cutLines(stripAnsi(result.output), maxLines);
    const out = scrubber.scrub(cut.text);
    const block = formatBlock({ command: cmd.text, output: out.text, exitCode: result.exitCode, signal: result.signal });
    const replaced = cmd.findings.length + out.findings.length;
    let where = "printed";
    let note;
    if (values.print) {
        process.stdout.write(block);
    }
    else {
        const copied = copyToClipboard(block);
        note = copied.note;
        if (copied.method) {
            where = `copied via ${copied.method}`;
        }
        else {
            process.stdout.write("\n" + block);
            where = "printed (no clipboard found)";
        }
    }
    if (values.map) {
        for (const e of scrubber.mapping())
            process.stderr.write(`${e.placeholder} = ${e.original}\n`);
    }
    if (note)
        process.stderr.write(`pasteproof: ${note}\n`);
    if (!values.quiet) {
        const parts = [`${where}: ${plural(out.text ? out.text.split("\n").length : 0, "line")}`];
        if (cut.cut > 0)
            parts.push(`${cut.cut} cut`);
        parts.push(`exit ${result.exitCode}`);
        parts.push(replaced === 0 ? "nothing to replace" : `replaced ${plural(replaced, "value")}`);
        let line = `pasteproof: ${parts.join(", ")}`;
        if (where === "copied via OSC 52")
            line += " (if nothing arrived, your terminal blocks OSC 52: use --print)";
        process.stderr.write(line + "\n");
    }
    return result.exitCode;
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
    // run reads its own help flag: the command after it may have a --help of its own.
    if (command === "run")
        return runRun(rest);
    if (rest.includes("-h") || rest.includes("--help")) {
        process.stdout.write(HELP);
        return 0;
    }
    if (command === "scrub")
        return runScrub(rest);
    if (command === "check")
        return runCheck(rest);
    process.stderr.write(`pasteproof: unknown command "${command}". Try scrub, check or run.\n`);
    return 2;
}
main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
}, (err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`pasteproof: ${message}\n`);
    process.exitCode = 2;
});
