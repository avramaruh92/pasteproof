// pasteproof run: runs a command, shows its output live, then scrubs the
// output and copies a paste-ready block. Node only (spawn, clipboard).
import { spawn, spawnSync } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { constants } from "node:os";
import { StringDecoder } from "node:string_decoder";
/** Run without a shell by default: the arguments reach the program as typed. */
export function runCommand(argv, opts) {
    return new Promise((resolve) => {
        const [file, ...args] = argv;
        const child = opts.shell
            ? spawn(argv.join(" "), { shell: true, stdio: ["inherit", "pipe", "pipe"] })
            : spawn(file, args, { stdio: ["inherit", "pipe", "pipe"] });
        let output = "";
        const outDecoder = new StringDecoder("utf8");
        const errDecoder = new StringDecoder("utf8");
        child.stdout.on("data", (chunk) => {
            opts.live.write(chunk);
            output += outDecoder.write(chunk);
        });
        child.stderr.on("data", (chunk) => {
            process.stderr.write(chunk);
            const text = errDecoder.write(chunk);
            if (opts.includeStderr)
                output += text;
        });
        // Ctrl-C reaches the command through the terminal; pasteproof stays up to copy what came before.
        const ignore = () => { };
        process.on("SIGINT", ignore);
        let startError;
        child.on("error", (err) => {
            startError = err;
        });
        child.on("close", (code, signal) => {
            process.removeListener("SIGINT", ignore);
            output += outDecoder.end();
            const rest = errDecoder.end();
            if (opts.includeStderr)
                output += rest;
            if (startError) {
                const notFound = startError.code === "ENOENT";
                resolve({
                    output,
                    exitCode: notFound ? 127 : 126,
                    signal: null,
                    error: notFound ? `command not found: ${file}` : `cannot run ${file}: ${startError.code ?? startError.message}`,
                });
                return;
            }
            if (signal) {
                const n = constants.signals[signal] ?? 0;
                resolve({ output, exitCode: 128 + n, signal });
                return;
            }
            resolve({ output, exitCode: code ?? 1, signal: null });
        });
    });
}
/** Clipboard methods to try, in order. Over SSH a local tool would fill the server's clipboard, so only OSC 52. */
export function clipboardPlan(platform, env) {
    const ssh = Boolean(env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT);
    const plan = [];
    if (!ssh) {
        if (platform === "darwin")
            plan.push({ kind: "tool", name: "pbcopy", file: "pbcopy", args: [] });
        else if (platform === "win32")
            plan.push({ kind: "tool", name: "clip", file: "clip", args: [] });
        else {
            if (env.WAYLAND_DISPLAY)
                plan.push({ kind: "tool", name: "wl-copy", file: "wl-copy", args: [] });
            if (env.DISPLAY) {
                plan.push({ kind: "tool", name: "xclip", file: "xclip", args: ["-selection", "clipboard"] });
                plan.push({ kind: "tool", name: "xsel", file: "xsel", args: ["--clipboard", "--input"] });
            }
        }
    }
    if (platform !== "win32")
        plan.push({ kind: "osc52" });
    return plan;
}
/** Terminals cap OSC 52 differently (VTE 4 KB, iTerm2 about 1 MB); stay well inside the common ones. */
export const OSC52_MAX_BYTES = 100_000;
export function osc52Sequence(text, tmux) {
    const seq = `\u001b]52;c;${Buffer.from(text, "utf8").toString("base64")}\u0007`;
    // Inside tmux, pass the sequence through to the outer terminal (needs allow-passthrough on).
    return tmux ? `\u001bPtmux;${seq.replace(/\u001b/g, "\u001b\u001b")}\u001b\\` : seq;
}
/** Copy text with the first method that works; method null means print it instead. */
export function copyToClipboard(text, env = process.env) {
    let note;
    for (const m of clipboardPlan(process.platform, env)) {
        if (m.kind === "tool") {
            // stdout and stderr ignored: wl-copy and xclip stay running to serve the clipboard.
            const r = spawnSync(m.file, m.args, { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: 5000 });
            if (!r.error && r.status === 0)
                return { method: m.name };
            continue;
        }
        const seq = osc52Sequence(text, Boolean(env.TMUX));
        if (seq.length > OSC52_MAX_BYTES) {
            note = `too big for OSC 52 (${Math.round(seq.length / 1000)} kB); lower --max-lines to copy it`;
            continue;
        }
        // Write to the terminal itself, so it works when stdout is piped.
        let fd;
        try {
            fd = openSync("/dev/tty", "w");
            writeSync(fd, seq);
            return { method: "OSC 52" };
        }
        catch {
            // No terminal (cron, CI): fall through to printing.
        }
        finally {
            if (fd !== undefined)
                closeSync(fd);
        }
    }
    return { method: null, note };
}
