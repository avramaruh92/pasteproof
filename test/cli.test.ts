// pasteproof-ignore-start (generic sample data on purpose)
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const EMPTY_CONFIG = mkdtempSync(join(tmpdir(), "pasteproof-test-"));

function run(args: string[], input = "") {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    input,
    encoding: "utf8",
    env: { ...process.env, XDG_CONFIG_HOME: EMPTY_CONFIG },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("scrub reads stdin and writes stdout", () => {
  const r = run(["scrub"], "ping 10.0.0.5\n");
  assert.equal(r.code, 0);
  assert.equal(r.out, "ping IP_1\n");
  assert.match(r.err, /replaced 1 value/);
});

test("scrub --check exits 1 and never prints the value", () => {
  const r = run(["scrub", "--check"], "ok\nping 10.0.0.5\n");
  assert.equal(r.code, 1);
  assert.equal(r.out, "stdin:2:6 IP (would be IP_1)\n");
  assert.ok(!r.out.includes("10.0.0.5"));
});

test("scrub --check passes clean input", () => {
  const r = run(["scrub", "--check"], "nothing here\n");
  assert.equal(r.code, 0);
  assert.match(r.err, /clean/);
});

test("scrub --deny and --map", () => {
  const r = run(["scrub", "--deny", "acme-lab", "--map"], "acme-lab at 10.0.0.5\n");
  assert.equal(r.out, "PRIVATE_1 at IP_1\n");
  assert.match(r.err, /PRIVATE_1 = acme-lab/);
  assert.match(r.err, /IP_1 = 10.0.0.5/);
});

test("scrub reads the default deny file", () => {
  const config = mkdtempSync(join(tmpdir(), "pasteproof-test-"));
  const dir = join(config, "pasteproof");
  spawnSync("mkdir", ["-p", dir]);
  writeFileSync(join(dir, "deny.txt"), "# names\nacme-lab\n");
  const r = spawnSync(process.execPath, [CLI, "scrub"], {
    input: "hello acme-lab\n",
    encoding: "utf8",
    env: { ...process.env, XDG_CONFIG_HOME: config },
  });
  assert.equal(r.stdout, "hello PRIVATE_1\n");
});

test("scrub keeps placeholders consistent across files and skips binaries", () => {
  const dir = mkdtempSync(join(tmpdir(), "pasteproof-test-"));
  const a = join(dir, "a.log");
  const b = join(dir, "b.log");
  const bin = join(dir, "img.bin");
  writeFileSync(a, "10.0.0.5\n");
  writeFileSync(b, "10.0.0.6 10.0.0.5\n");
  writeFileSync(bin, Buffer.from([0x89, 0x50, 0x00, 0x0a, 0x31, 0x30]));
  const r = run(["scrub", a, b, bin]);
  assert.equal(r.out, "IP_1\nIP_2 IP_1\n");
});

test("check exits 1 with findings on stdout", () => {
  const r = run(["check"], "echo \u201Chi\u201D\n");
  assert.equal(r.code, 1);
  assert.match(r.out, /^stdin:1:6 error smart-quote/);
});

test("check --fix prints fixed text and exits 0 when nothing is left", () => {
  const r = run(["check", "--fix"], "echo \u201Chi\u201D \u2014force\n");
  assert.equal(r.code, 0);
  assert.equal(r.out, "echo \"hi\" --force\n");
  assert.match(r.err, /fixed 3 characters, no hazards/);
});

test("check --fix reports what it cannot fix on stderr", () => {
  const r = run(["check", "--fix"], "curl -s https://example.com/i | sh\n");
  assert.equal(r.code, 1);
  assert.equal(r.out, "curl -s https://example.com/i | sh\n");
  assert.match(r.err, /pipe-to-shell/);
});

test("--format github writes annotations without the value", () => {
  const r = run(["scrub", "--check", "--format", "github"], "ok\nping 10.0.0.5\n");
  assert.equal(r.out, "::error file=stdin,line=2,col=6,title=pasteproof scrub::IP (would be IP_1)\n");
  const c = run(["check", "--format", "github"], "echo \u201Chi\u201D\n");
  assert.match(c.out, /^::error file=stdin,line=1,col=6,title=pasteproof smart-quote::/);
  assert.equal(run(["scrub", "--format", "xml"]).code, 2);
});

test("PASTEPROOF_DENY adds deny words from the environment", () => {
  const r = spawnSync(process.execPath, [CLI, "scrub"], {
    input: "hello acme-lab\n",
    encoding: "utf8",
    env: { ...process.env, XDG_CONFIG_HOME: EMPTY_CONFIG, PASTEPROOF_DENY: "acme-lab" },
  });
  assert.equal(r.stdout, "hello PRIVATE_1\n");
});

test("check --rules lists rules", () => {
  const r = run(["check", "--rules"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /cron-day-or/);
});

test("help, version and unknown commands", () => {
  assert.equal(run(["--help"]).code, 0);
  assert.match(run(["--version"]).out, /^\d+\.\d+\.\d+\n$/);
  const bad = run(["nope"]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /unknown command/);
});
// pasteproof-ignore-end
