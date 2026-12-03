// pasteproof-ignore-start (generic sample data on purpose)
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cutLines, fenceFor, formatBlock, shellQuote, stripAnsi } from "../src/paste.ts";
import { clipboardPlan, osc52Sequence } from "../src/run.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const EMPTY_CONFIG = mkdtempSync(join(tmpdir(), "pasteproof-test-"));
const NODE = process.execPath;

// Always --print in tests, so the test run never touches the real clipboard.
function run(args: string[]) {
  const r = spawnSync(NODE, [CLI, "run", ...args], {
    encoding: "utf8",
    env: { ...process.env, XDG_CONFIG_HOME: EMPTY_CONFIG },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("stripAnsi drops colours and keeps what a carriage return left", () => {
  assert.equal(stripAnsi("\u001b[31mred\u001b[0m ok"), "red ok");
  assert.equal(stripAnsi("\u001b]0;title\u0007done"), "done");
  assert.equal(stripAnsi("10%\r50%\r100%\nnext\r\n"), "100%\nnext\n");
});

test("fenceFor is longer than any backtick run", () => {
  assert.equal(fenceFor("plain"), "```");
  assert.equal(fenceFor("a ``` b"), "````");
  assert.equal(fenceFor("````` x"), "``````");
});

test("shellQuote leaves simple words and quotes the rest", () => {
  assert.equal(shellQuote("docker"), "docker");
  assert.equal(shellQuote("--since=1h"), "--since=1h");
  assert.equal(shellQuote("two words"), "'two words'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.equal(shellQuote(""), "''");
});

test("cutLines keeps the first third and last two thirds", () => {
  const text = Array.from({ length: 20 }, (_, i) => String(i + 1)).join("\n") + "\n";
  const r = cutLines(text, 6);
  assert.equal(r.cut, 14);
  assert.equal(r.text, "1\n2\n[... 14 lines cut ...]\n17\n18\n19\n20");
  assert.equal(cutLines(text, 0).cut, 0);
  assert.equal(cutLines("a\nb\n", 6).text, "a\nb");
});

test("formatBlock puts the command in the fence and the exit code under it", () => {
  assert.equal(
    formatBlock({ command: "ls", output: "a\nb\n", exitCode: 0 }),
    "```console\n$ ls\na\nb\n```\nExit code: 0\n",
  );
  assert.equal(
    formatBlock({ command: "sleep 9", output: "", exitCode: 130, signal: "SIGINT" }),
    "```console\n$ sleep 9\n```\nExit code: 130 (SIGINT)\n",
  );
});

test("clipboardPlan: local tools first, only OSC 52 over SSH", () => {
  assert.deepEqual(clipboardPlan("darwin", {}).map((m) => (m.kind === "tool" ? m.name : m.kind)), ["pbcopy", "osc52"]);
  assert.deepEqual(
    clipboardPlan("linux", { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }).map((m) => (m.kind === "tool" ? m.name : m.kind)),
    ["wl-copy", "xclip", "xsel", "osc52"],
  );
  assert.deepEqual(clipboardPlan("linux", {}).map((m) => m.kind), ["osc52"]);
  assert.deepEqual(clipboardPlan("darwin", { SSH_CONNECTION: "10.0.0.2 50000 10.0.0.3 22" }).map((m) => m.kind), ["osc52"]);
});

test("osc52Sequence encodes base64 and wraps for tmux", () => {
  assert.equal(osc52Sequence("hi", false), "\u001b]52;c;aGk=\u0007");
  assert.equal(osc52Sequence("hi", true), "\u001bPtmux;\u001b\u001b]52;c;aGk=\u0007\u001b\\");
});

test("run --print scrubs command and output and passes the exit code through", () => {
  const r = run(["--print", "--", NODE, "-e", "console.log('ping 10.0.0.5'); process.exit(3)", "10.0.0.5"]);
  assert.equal(r.code, 3);
  assert.match(r.out, /^```console\n\$ \S+ -e '.*' IP_1\nping IP_1\n```\nExit code: 3\n$/);
  assert.ok(!r.out.includes("10.0.0.5"));
  // The live copy goes to stderr with --print.
  assert.match(r.err, /ping 10\.0\.0\.5/);
  assert.match(r.err, /printed: 1 line, exit 3, replaced \d+ values/);
});

test("run merges stderr, or leaves it out with --no-stderr", () => {
  const script = "console.log('out'); console.error('err')";
  assert.match(run(["--print", "--", NODE, "-e", script]).out, /\nout\nerr\n```/);
  assert.match(run(["--print", "--no-stderr", "--", NODE, "-e", script]).out, /\nout\n```/);
});

test("run --shell runs pipes; without it the arguments are not split", () => {
  const piped = run(["--print", "--shell", "--", "echo alice@acme-corp.io 10.0.0.7 | tr a-z A-Z"]);
  assert.equal(piped.code, 0);
  assert.match(piped.out, /\$ echo EMAIL_1 IP_1 \| tr a-z A-Z\n/);
  const literal = run(["--print", "--", "echo", "a | b"]);
  assert.match(literal.out, /\$ echo 'a \| b'\na \| b\n/);
});

test("run cuts long output with --max-lines", () => {
  const r = run(["--print", "--max-lines", "3", "--", NODE, "-e", "for (let i = 1; i <= 10; i++) console.log(i)"]);
  assert.match(r.out, /\n1\n\[\.\.\. 7 lines cut \.\.\.\]\n9\n10\n```/);
  assert.match(r.err, /7 cut/);
});

test("run --deny and --map (map stays on stderr)", () => {
  const r = run(["--print", "--deny", "acme-lab", "--map", "--", NODE, "-e", "console.log('acme-lab up')"]);
  assert.match(r.out, /\nPRIVATE_1 up\n/);
  assert.ok(!r.out.includes("acme-lab"));
  assert.match(r.err, /PRIVATE_1 = acme-lab/);
});

test("run options stop at the command, so its own flags are left alone", () => {
  const r = run(["--print", NODE, "-e", "console.log(process.argv.slice(1).join(' '))", "--", "--help", "--print"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /\n--help --print\n```/);
});

test("run reports a missing command with 127, a signal with 128+n", () => {
  const missing = run(["--print", "--", "pasteproof-no-such-command"]);
  assert.equal(missing.code, 127);
  assert.match(missing.err, /command not found/);
  if (process.platform !== "win32") {
    const killed = run(["--print", "--", NODE, "-e", "process.kill(process.pid, 'SIGTERM')"]);
    assert.equal(killed.code, 143);
    assert.match(killed.out, /Exit code: 143 \(SIGTERM\)/);
  }
});

test("run needs a command and a sane --max-lines", () => {
  assert.equal(run([]).code, 2);
  assert.equal(run(["--max-lines", "x", "--", "true"]).code, 2);
  assert.equal(run(["--help"]).code, 0);
});
// pasteproof-ignore-end
