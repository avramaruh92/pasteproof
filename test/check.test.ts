import { test } from "node:test";
import assert from "node:assert/strict";
import { check, fix } from "../src/check.ts";

const rules = (text: string, opts = {}) => check(text, opts).map((f) => f.rule);

test("clean commands pass", () => {
  assert.deepEqual(rules("ls -la\necho 'hi' && cd /tmp\n"), []);
});

test("smart quotes and dashes are errors", () => {
  const f = check("echo \u201Chi\u201D \u2014force \u2013v");
  assert.deepEqual(f.map((x) => x.rule), ["smart-quote", "smart-quote", "unicode-dash", "unicode-dash"]);
  assert.ok(f.every((x) => x.severity === "error" && x.fixable));
  assert.deepEqual(f.map((x) => x.column), [6, 9, 11, 18]);
});

test("unicode spaces and invisible characters", () => {
  assert.deepEqual(rules("ls\u00A0-la"), ["unicode-space"]);
  assert.deepEqual(rules("rm\u200B file"), ["invisible"]);
  assert.deepEqual(rules("echo \u202Eabc"), ["invisible"]);
});

test("other non-ASCII is one warning per line", () => {
  const f = check("echo caf\u00E9 na\u00EFve \u{1F600}");
  assert.equal(f.length, 1);
  assert.equal(f[0]!.rule, "non-ascii");
  assert.equal(f[0]!.message, "3 non-ASCII characters");
});

test("fix repairs quotes, dashes, spaces and invisibles", () => {
  const r = fix("echo \u201Chi\u201D \u2018x\u2019 \u2014force \u2013v\u00A0a\u200Bb");
  assert.equal(r.text, "echo \"hi\" 'x' --force -v ab");
  assert.equal(r.fixed, 8);
  assert.deepEqual(check(r.text), []);
});

test("long lines", () => {
  assert.deepEqual(rules("x".repeat(1025)), ["long-line"]);
  assert.deepEqual(rules("x".repeat(1024)), []);
  assert.deepEqual(rules("x".repeat(90), { maxLineLength: 80 }), ["long-line"]);
});

test("heredocs: warned, and unclosed or indented markers are errors", () => {
  assert.deepEqual(rules("cat <<EOF > f\nhi\nEOF"), ["heredoc"]);
  assert.deepEqual(rules("cat <<'EOF' > f\nhi\n  EOF"), ["heredoc", "heredoc-unclosed"]);
  assert.match(check("cat <<EOF\nhi")[1]!.message, /never appears/);
  assert.deepEqual(rules("cat <<-EOF\n\thi\n\tEOF"), ["heredoc"]);
  assert.deepEqual(rules("tr a b <<< 'text'"), []);
});

test("sudo and rm -rf only matter in a multi-line paste", () => {
  assert.deepEqual(rules("sudo apt update"), []);
  assert.deepEqual(rules("cd /srv\nsudo apt update"), ["hidden-sudo"]);
  assert.deepEqual(rules("cd /srv\nrm -rf ./build"), ["hidden-rm-rf"]);
  assert.deepEqual(rules("cd /srv\nrm -r -f ./build"), ["hidden-rm-rf"]);
  assert.deepEqual(rules("cd /srv\nrm --recursive --force x"), ["hidden-rm-rf"]);
  assert.deepEqual(rules("cd /srv\nrm -r ./build"), []);
  assert.deepEqual(rules("echo pseudo\necho rm -rf is bad"), []);
});

test("curl or wget piped into a shell", () => {
  assert.deepEqual(rules("curl -fsSL https://get.example.com | sh"), ["pipe-to-shell"]);
  assert.deepEqual(rules("wget -qO- https://example.com/i | sudo -E bash -s"), ["pipe-to-shell"]);
  assert.deepEqual(rules("curl -s https://example.com/x.json | jq ."), []);
});

test("pipelines whose last command hides a failure", () => {
  assert.deepEqual(rules("make build | tee build.log"), ["hidden-pipe-failure"]);
  assert.deepEqual(rules("cat notes.txt | pbcopy"), ["hidden-pipe-failure"]);
  assert.deepEqual(rules("set -o pipefail\nmake | tee log"), []);
  assert.deepEqual(rules("a || b"), []);
  assert.deepEqual(rules("echo 'a | tee' && ls"), []);
  assert.deepEqual(rules("grep x f | jq ."), []);
});

test("cron lines with both day fields set", () => {
  assert.deepEqual(rules("0 9 1-31 1-12 1 /usr/bin/backup"), ["cron-day-or"]);
  assert.deepEqual(rules("0 9 15 * mon-fri run"), ["cron-day-or"]);
  assert.deepEqual(rules("0 9 * * 1 run"), []);
  assert.deepEqual(rules("0 9 1 * * run"), []);
  assert.deepEqual(rules("0 9 */2 * 1 run"), []);
  assert.deepEqual(rules("echo 1 2 3 4 5"), []);
});

test("comments are not commands", () => {
  assert.deepEqual(rules("# curl https://example.com | sh\nls"), []);
});

test("Windows line endings", () => {
  assert.deepEqual(rules("ls\r\ncd /tmp\r\n"), []);
});
