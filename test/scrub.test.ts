// pasteproof-ignore-start (generic sample data on purpose)
import { test } from "node:test";
import assert from "node:assert/strict";
import { scrub, Scrubber } from "../src/scrub.ts";

const out = (text: string, opts = {}) => scrub(text, opts).text;

test("IPv4: private and public, consistent placeholders", () => {
  assert.equal(
    out("from 10.0.0.5 to 45.77.10.20, again 10.0.0.5"),
    "from IP_1 to IP_2, again IP_1",
  );
});

test("IPv4: keeps loopback, any-address and netmasks", () => {
  const text = "listen 0.0.0.0:80 and 127.0.0.1, mask 255.255.255.0";
  assert.equal(out(text), text);
});

test("IPv4: keeps CIDR suffix and ports", () => {
  assert.equal(out("172.16.0.0/24 and 172.16.0.20:8080"), "IP_1/24 and IP_2:8080");
});

test("IPv4: ignores version strings and out-of-range numbers", () => {
  const text = "v1.2.3.4 and 999.1.1.1 and 1.2.3.4.5";
  assert.equal(out(text), text);
});

test("IPv6: full and compressed, but not :: or ::1", () => {
  assert.equal(out("addr 2a01:4f8::1 and fe80::1%eth0 and ::1"), "addr IP_1 and IP_2%eth0 and ::1");
  assert.equal(out("2a01:04f8:0000:0000:0000:ff00:0042:8329"), "IP_1");
});

test("documentation IPs (RFC 5737, RFC 3849) stay", () => {
  const text = "192.0.2.1 198.51.100.7 203.0.113.250/24 2001:db8::1 2001:0db8:0:0:0:0:0:42";
  assert.equal(out(text), text);
});

test("ranges next to the documentation ones are still scrubbed", () => {
  assert.equal(out("192.0.3.1 198.51.101.7 203.0.114.1 2001:db9::1"), "IP_1 IP_2 IP_3 IP_4");
});

test("IPv6: leaves times and C++ scopes alone", () => {
  const text = "at 12:30:45 call std::vector and a::b";
  assert.equal(out(text), text);
});

test("MAC addresses, colon and dash forms map to one placeholder", () => {
  assert.equal(out("3c:22:fb:00:11:22 / 3C-22-FB-00-11-22"), "MAC_1 / MAC_1");
  assert.equal(out("ff:ff:ff:ff:ff:ff"), "ff:ff:ff:ff:ff:ff");
});

test("emails", () => {
  assert.equal(out("mail alice@example-mail.org or ALICE@example-mail.org"), "mail EMAIL_1 or EMAIL_1");
});

test("emails: keeps git@ remotes and example.com", () => {
  const text = "git@github.com:acme/app.git and someone@example.com";
  assert.equal(out(text), text);
});

test("tailnet names keep the .ts.net suffix", () => {
  assert.equal(out("ssh box1.tail1234.ts.net"), "ssh TAILNET_1.ts.net");
});

test("FQDNs, including private suffixes", () => {
  assert.equal(
    out("nas.home.lan and printer.local and api.acme-corp.io"),
    "HOST_1 and HOST_2 and HOST_3",
  );
});

test("FQDNs: leaves file names and well-known public hosts", () => {
  const text = "edit compose.yaml, app.log, README.md, install.sh; pull from ghcr.io and docker.io";
  assert.equal(out(text), text);
});

test("FQDNs: leaves XML and SVG namespaces", () => {
  const text = '<svg xmlns="http://www.w3.org/2000/svg">';
  assert.equal(out(text), text);
});

test("FQDNs: leaves Java-style package paths", () => {
  const text = "at com.acme.app.Main.run(Main.java:10)";
  assert.equal(out(text), text);
});

test("FQDNs: member access and calls in code are not hosts", () => {
  const text = [
    "cli.Info() and check.Info",
    "console.info(\"x\") and logger.dev(msg)",
    "logging.INFO and os.Dev and myApp.io",
    "const a = req.app; self.dev = cfg.sh",
  ].join("\n");
  assert.equal(out(text), text);
});

test("FQDNs: real hosts still caught next to the code rules", () => {
  assert.equal(
    out("NAS.HOME.LAN and Server1.lan and router.lan and app.acme-corp.io and grafana.dev and cli.home"),
    "HOST_1 and HOST_2 and HOST_3 and HOST_4 and HOST_5 and HOST_6",
  );
  assert.equal(out("open https://wiki.acme-corp.info/x (internal)"), "open https://HOST_1/x (internal)");
});

test("FQDNs: camelCase machine names are hosts on LAN suffixes or with a hyphen", () => {
  assert.equal(
    out("Darwin Alices-MacBook-Pro.local 25.5.0 and myBox.lan and Bobs-MacBook.io"),
    "Darwin HOST_1 25.5.0 and HOST_2 and HOST_3",
  );
});

test("FQDNs inside URLs", () => {
  assert.equal(out("https://git.acme-corp.io/repo"), "https://HOST_1/repo");
});

test("home paths keep the structure, and the name is replaced everywhere", () => {
  assert.equal(
    out("/home/alice/app and /Users/alice/.ssh and C:\\Users\\alice\\x, owner alice"),
    "/home/USER_1/app and /Users/USER_1/.ssh and C:\\Users\\USER_1\\x, owner USER_1",
  );
});

test("home paths: generic names stay", () => {
  const text = "/home/runner/work and /Users/Shared/x and /home/ubuntu";
  assert.equal(out(text), text);
});

test("shell prompts and ssh targets", () => {
  assert.equal(out("bob@server1:~$ uptime\nssh bob@server1"), "USER_1@HOST_1:~$ uptime\nssh USER_1@HOST_1");
});

test("shell prompts: npm and docker tags are not hosts", () => {
  const text = "npx typescript@latest and nginx@sha256:abc";
  assert.equal(out(text), text);
});

test("config keys in code are not hosts", () => {
  const text = "interface Opts {\n  host: string;\n}\nconst host = m[2];";
  assert.equal(out(text), text);
});

test("hostnames from config keys are replaced everywhere", () => {
  assert.equal(
    out("hostname: server1\nlogs from server1 ok"),
    "hostname: HOST_1\nlogs from HOST_1 ok",
  );
  assert.equal(out("Host backup-box\n  HostName 10.0.0.9"), "Host HOST_1\n  HostName IP_1");
});

test("token values stop at punctuation", () => {
  assert.equal(out("see `?token=`, then"), "see `?token=`, then");
});

test("URL credentials and token parameters", () => {
  assert.equal(
    out("https://admin:s3cret@db.acme-corp.io/x?token=abc123&page=2&api_key=zz"),
    "https://TOKEN_1@HOST_1/x?token=TOKEN_2&page=2&api_key=TOKEN_3",
  );
});

test("deny list: whole words, case-insensitive, wins over other rules", () => {
  assert.equal(
    out("Acme-Lab runs acme-lab.example.org; acmelabs stays", { deny: ["acme-lab"] }),
    "PRIVATE_1 runs PRIVATE_1.example.org; acmelabs stays",
  );
});

test("keep list", () => {
  assert.equal(out("10.0.0.5 and 10.0.0.6", { keep: ["10.0.0.5"] }), "10.0.0.5 and IP_1");
});

test("scrubbing twice changes nothing and never reuses a number", () => {
  const once = out("10.0.0.5 nas.home.lan");
  assert.equal(out(once), once);
  assert.equal(out("IP_1 then 10.0.0.7"), "IP_1 then IP_2");
});

test("one Scrubber keeps placeholders consistent across inputs", () => {
  const s = new Scrubber();
  assert.equal(s.scrub("a 10.0.0.5").text, "a IP_1");
  assert.equal(s.scrub("b 10.0.0.6 10.0.0.5").text, "b IP_2 IP_1");
  assert.deepEqual(
    s.mapping().map((e) => `${e.placeholder}=${e.original}`),
    ["IP_1=10.0.0.5", "IP_2=10.0.0.6"],
  );
});

test("findings carry line and column", () => {
  const { findings } = scrub("ok\n  10.0.0.5");
  assert.deepEqual(findings.map((f) => [f.kind, f.line, f.column]), [["IP", 2, 3]]);
});

test("ignore markers: single line and blocks", () => {
  // Built by concatenation so this file's own ignore block stays open.
  const IGNORE = "pasteproof-" + "ignore";
  const text = [
    "10.0.0.1",
    `10.0.0.2 # ${IGNORE}`,
    `<!-- ${IGNORE}-start -->`,
    "10.0.0.3",
    `<!-- ${IGNORE}-end -->`,
    "10.0.0.4",
  ].join("\n");
  assert.equal(
    out(text),
    ["IP_1", `10.0.0.2 # ${IGNORE}`, `<!-- ${IGNORE}-start -->`, "10.0.0.3", `<!-- ${IGNORE}-end -->`, "IP_2"].join("\n"),
  );
});

test("a realistic compose log", () => {
  const log = [
    "app-1  | connecting to db.acme-corp.io (10.0.0.12)",
    "app-1  | config loaded from /home/alice/stack/.env",
    "app-1  | webhook https://hooks.acme-corp.io/in?token=Zx9qk2",
    "app-1  | peer box1.tail1234.ts.net 100.101.102.103 ok",
  ].join("\n");
  assert.equal(
    out(log),
    [
      "app-1  | connecting to HOST_1 (IP_1)",
      "app-1  | config loaded from /home/USER_1/stack/.env",
      "app-1  | webhook https://HOST_2/in?token=TOKEN_1",
      "app-1  | peer TAILNET_1.ts.net IP_2 ok",
    ].join("\n"),
  );
});
// pasteproof-ignore-end
