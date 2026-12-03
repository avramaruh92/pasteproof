// The scrub engine: finds infrastructure and personal identifiers and swaps
// them for consistent placeholders (IP_1, HOST_2, ...). Pure functions only,
// no Node APIs, so the same code can run in a browser page.

import { locate, lineStarts } from "./text.ts";

export type Kind =
  | "PRIVATE"
  | "TOKEN"
  | "EMAIL"
  | "TAILNET"
  | "MAC"
  | "IP"
  | "USER"
  | "HOST";

export const KINDS: readonly Kind[] = [
  "PRIVATE",
  "TOKEN",
  "EMAIL",
  "TAILNET",
  "MAC",
  "IP",
  "USER",
  "HOST",
];

export interface ScrubOptions {
  /** Words or names to always replace (case-insensitive, whole word). */
  deny?: string[];
  /** Values to never replace (case-insensitive, exact). */
  keep?: string[];
}

export interface ScrubFinding {
  kind: Kind;
  placeholder: string;
  /** Offset in the input text. */
  index: number;
  length: number;
  line: number;
  column: number;
}

export interface ScrubResult {
  text: string;
  findings: ScrubFinding[];
}

export interface MappingEntry {
  kind: Kind;
  placeholder: string;
  original: string;
}

interface Candidate {
  start: number;
  end: number;
  kind: Kind;
  value: string;
  priority: number;
}

// Names that are the same on every machine and identify nobody.
const GENERIC_USERS = new Set([
  "root", "admin", "administrator", "ubuntu", "debian", "user", "pi", "git",
  "runner", "node", "nobody", "www-data", "ec2-user", "shared", "public",
  "default", "all users", "guest",
]);
const GENERIC_HOSTS = new Set([
  "localhost", "ip6-localhost", "host", "hostname",
  // Type names and placeholders seen in code and docs, not real hosts.
  "string", "str", "number", "int", "boolean", "bool", "any", "null", "none",
  "true", "false", "undefined", "value", "required", "optional", "auto",
]);

// Not hosts: npm/docker tags and digests that look like user@host.
const NOT_HOSTS = new Set([
  "latest", "next", "beta", "alpha", "canary", "stable", "lts", "main",
  "master", "sha256", "sha512", "sha1", "md5",
]);

// Public names that leak nothing; scrubbing them only hurts readability.
const KEEP_HOSTS = new Set([
  "example.com", "example.net", "example.org", "localhost", "localhost.localdomain",
  "github.com", "api.github.com", "raw.githubusercontent.com", "gist.github.com",
  "objects.githubusercontent.com", "docker.io", "registry-1.docker.io",
  "hub.docker.com", "docker.com", "ghcr.io", "quay.io", "gcr.io", "mcr.microsoft.com",
  "registry.npmjs.org", "npmjs.com", "www.npmjs.com", "pypi.org", "files.pythonhosted.org",
  "archive.ubuntu.com", "security.ubuntu.com", "ubuntu.com", "deb.debian.org",
  "debian.org", "google.com", "www.google.com", "cloudflare.com", "one.one.one.one",
  "tailscale.com", "login.tailscale.com", "pkgs.tailscale.com", "ts.net",
  "letsencrypt.org", "acme-v02.api.letsencrypt.org", "nodejs.org", "deno.land",
  "brew.sh", "formulae.brew.sh", "wikipedia.org", "en.wikipedia.org",
  "img.shields.io", "shields.io", "npmjs.org",
  "www.w3.org", "w3.org", "schemas.xmlsoap.org", "json-schema.org", "schema.org",
]);
const KEEP_HOST_SUFFIXES = [".example", ".example.com", ".example.net", ".example.org", ".invalid", ".localhost", ".test"];

// A curated TLD list instead of the full IANA one: real hostnames in logs
// end in these, while file names (app.log, notes.txt) do not.
const TLDS = new Set([
  "com", "net", "org", "io", "dev", "app", "ai", "co", "me", "cloud", "xyz",
  "info", "biz", "tech", "site", "online", "live", "pro", "tv", "us", "uk",
  "de", "fr", "nl", "eu", "ca", "au", "br", "es", "it", "pl", "ch", "se",
  "no", "fi", "dk", "at", "be", "pt", "tr", "ru", "jp", "cn", "in", "kr",
  "sg", "nz", "ie", "cz", "gr", "hu", "ro", "il", "za", "mx", "ar", "cl",
  "sh", "gg", "so", "cc", "to", "ly", "fm", "lan", "local", "home",
  "internal", "localdomain", "corp", "intranet", "private", "arpa", "test",
  "example", "invalid", "localhost", "network", "systems", "services", "email",
]);
// TLDs that double as file extensions: only trusted with 3+ labels.
const AMBIGUOUS_TLDS = new Set(["ai", "sh", "so", "cc", "pl", "md", "rs", "py", "ps", "tf", "in"]);

const PLACEHOLDER_RE = new RegExp(`(?<![\\w-])(${KINDS.join("|")})_(\\d+)(?![\\w-])`, "g");
const IS_PLACEHOLDER = new RegExp(`^(?:${KINDS.join("|")})_\\d+$`);

function isKeptHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (KEEP_HOSTS.has(h)) return true;
  return KEEP_HOST_SUFFIXES.some((s) => h.endsWith(s) || h === s.slice(1));
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wordRe(words: string[]): RegExp | null {
  const list = [...new Set(words.map((w) => w.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map(escapeRe);
  if (list.length === 0) return null;
  return new RegExp(`(?<![A-Za-z0-9_])(?:${list.join("|")})(?![A-Za-z0-9_])`, "gi");
}

// Documentation ranges (RFC 5737, RFC 3849): reserved for examples, they
// can never point at a real machine, so they leak nothing.
const DOC_IPV4_PREFIXES = ["192.0.2.", "198.51.100.", "203.0.113."];

function isIPv4Kept(ip: string): boolean {
  return (
    ip === "0.0.0.0" ||
    ip.startsWith("127.") ||
    ip.startsWith("255.") ||
    DOC_IPV4_PREFIXES.some((p) => ip.startsWith(p))
  );
}

/** 2001:db8::/32, the IPv6 documentation prefix. */
function isIPv6Doc(ip: string): boolean {
  const groups = ip.toLowerCase().split(":");
  return groups.length > 2 && /^0{0,3}2001$/.test(groups[0]!) && /^0{0,2}db8$/.test(groups[1]!);
}

// Receivers that start member access in code (cli.Info, req.app, self.dev).
// A two-label name starting with one of these is code, not a host.
const CODE_RECEIVERS = new Set([
  "this", "self", "cls", "super", "ctx", "context", "req", "request", "res",
  "response", "resp", "cli", "cmd", "command", "app", "cfg", "conf", "config",
  "opts", "options", "args", "argv", "params", "props", "state", "check",
  "checks", "console", "logger", "log", "logging", "os", "sys", "process",
  "window", "document", "module", "exports", "err", "error", "event", "evt",
  "msg", "result", "env", "settings", "flags", "util", "utils", "conn", "fs",
  "json", "t", "e", "m", "r", "s", "x", "c", "p",
]);
// LAN suffixes are never code, so the receiver rule leaves them alone.
const LAN_TLDS = new Set(["lan", "local", "home", "internal", "localdomain", "corp", "intranet", "private", "arpa"]);

/**
 * True when a dotted name that ends in a TLD is really code: a call
 * (console.info(...)), a capitalized or upper-case member (check.Info,
 * logging.INFO), a camelCase receiver (myApp.dev), or a common receiver
 * name (req.app). Real hostnames are lowercase in practice and are not
 * followed straight away by "(".
 */
function looksLikeCode(name: string, nextChar: string): boolean {
  if (nextChar === "(") return true;
  const labels = name.split(".");
  const last = labels[labels.length - 1]!;
  // Alices-MacBook-Pro.local is a machine, never code. pasteproof-ignore
  if (LAN_TLDS.has(last.toLowerCase())) return false;
  const rest = labels.slice(0, -1).join(".");
  if (/[A-Z]/.test(last) && /[a-z]/.test(rest + last)) return true;
  if (labels.length === 2) {
    const first = labels[0]!;
    // Identifiers cannot hold a hyphen, so My-MacBook.com is a host. pasteproof-ignore
    if (/[a-z][A-Z]/.test(first) && !first.includes("-")) return true;
    if (CODE_RECEIVERS.has(first)) return true;
  }
  return false;
}

function isIPv6(s: string): boolean {
  if (!/\d/.test(s)) return false;
  const doubles = s.split("::").length - 1;
  if (doubles > 1) return false;
  const groups = s.split(":").filter((g) => g !== "");
  if (groups.some((g) => !/^[0-9A-Fa-f]{1,4}$/.test(g))) return false;
  if (doubles === 0) return groups.length === 8;
  return groups.length >= 1 && groups.length <= 7;
}

const IPV4_RE = /(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w]|\.\d)/g;
const IPV6_RE = /(?<![\w:.])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])/g;
const MAC_RE = /(?<![\w:-])[0-9A-Fa-f]{2}([:-])(?:[0-9A-Fa-f]{2}\1){4}[0-9A-Fa-f]{2}(?![\w:-])/g;
const EMAIL_RE = /(?<![\w.%+-])([A-Za-z0-9._%+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,63})(?![\w-])/g;
const TAILNET_RE = /(?<![\w.-])((?:[A-Za-z0-9-]+\.)+)ts\.net(?![\w-])/gi;
const FQDN_RE = /(?<![\w.-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+([A-Za-z]{2,63})(?![\w-]|\.[\w-])/g;
const URL_USERINFO_RE = /\b[a-z][a-z0-9+.-]*:\/\/([^\s/:@]+:[^\s/@]+)@/gi;
const URL_TOKEN_RE = /[?&#;](?:access_token|refresh_token|id_token|token|api_key|apikey|api-key|key|secret|client_secret|sig|signature|password|passwd|pwd|auth|code|session|sessionid|sid|jwt|x-amz-signature|x-amz-credential|x-amz-security-token)=([A-Za-z0-9._~%+/=-]+)/gi;
const HOME_RE = /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\|[A-Za-z]:\/Users\/)([^/\\\s:"'*?<>|]+)/g;
const PROMPT_RE = /(?<![\w.%+/@-])([a-z_][a-z0-9_.-]*)@([A-Za-z][A-Za-z0-9-]*)(?![\w.@-])/g;
// Config lines only (YAML, env, ini): the key starts the line, the value ends it.
const KV_HOST_RE = /^[ \t]*(?:-[ \t]+)?(?:export[ \t]+)?["']?(?:hostname|host_name|server_name|servername|host)["']?[ \t]*[:=][ \t]*["']?([A-Za-z][A-Za-z0-9-]*)["']?[ \t]*,?[ \t]*(?:#.*)?$/gim;
const SSH_HOST_RE = /^[ \t]*(?:Host|HostName)[ \t]+([A-Za-z][\w-]*)[ \t]*$/gim;

export class Scrubber {
  private readonly deny: string[];
  private readonly keep: Set<string>;
  private readonly values = new Map<Kind, Map<string, string>>();
  private readonly originals = new Map<string, string>();
  private readonly counters = new Map<Kind, number>();
  private readonly learnedUsers = new Set<string>();
  private readonly learnedHosts = new Set<string>();

  constructor(options: ScrubOptions = {}) {
    this.deny = options.deny ?? [];
    this.keep = new Set((options.keep ?? []).map((k) => k.toLowerCase()));
  }

  scrub(text: string): ScrubResult {
    this.bumpCountersPast(text);
    const candidates = this.collect(text);
    const chosen = pickNonOverlapping(candidates, text.length);
    const starts = lineStarts(text);
    const findings: ScrubFinding[] = [];
    let out = "";
    let pos = 0;
    for (const c of chosen) {
      const placeholder = this.placeholderFor(c.kind, c.value);
      const { line, column } = locate(starts, c.start);
      findings.push({ kind: c.kind, placeholder, index: c.start, length: c.end - c.start, line, column });
      out += text.slice(pos, c.start) + placeholder;
      pos = c.end;
    }
    out += text.slice(pos);
    return { text: out, findings };
  }

  /** Placeholder to original value, in order of first use. */
  mapping(): MappingEntry[] {
    const entries: MappingEntry[] = [];
    for (const [kind, map] of this.values) {
      for (const [key, placeholder] of map) {
        entries.push({ kind, placeholder, original: this.originals.get(`${kind}:${key}`) ?? key });
      }
    }
    return entries;
  }

  private bumpCountersPast(text: string): void {
    // If the input already holds placeholders (scrubbed twice), number past them.
    for (const m of text.matchAll(PLACEHOLDER_RE)) {
      const kind = m[1] as Kind;
      const n = Number(m[2]);
      if (n > (this.counters.get(kind) ?? 0)) this.counters.set(kind, n);
    }
  }

  private placeholderFor(kind: Kind, value: string): string {
    const key = normalize(kind, value);
    let map = this.values.get(kind);
    if (!map) {
      map = new Map();
      this.values.set(kind, map);
    }
    let p = map.get(key);
    if (!p) {
      const n = (this.counters.get(kind) ?? 0) + 1;
      this.counters.set(kind, n);
      p = `${kind}_${n}`;
      map.set(key, p);
      this.originals.set(`${kind}:${key}`, value);
    }
    return p;
  }

  private kept(value: string): boolean {
    return this.keep.has(value.toLowerCase());
  }

  private collect(text: string): Candidate[] {
    const out: Candidate[] = [];
    const add = (start: number, value: string, kind: Kind, priority: number) => {
      if (!value || this.kept(value) || IS_PLACEHOLDER.test(value)) return;
      out.push({ start, end: start + value.length, kind, value, priority });
    };

    // 0. The user's own deny list wins over everything.
    const deny = wordRe(this.deny);
    if (deny) for (const m of text.matchAll(deny)) add(m.index, m[0], "PRIVATE", 0);

    // 1. Credentials and tokens inside URLs.
    for (const m of text.matchAll(URL_USERINFO_RE)) {
      const info = m[1]!;
      add(m.index + m[0].indexOf(info), info, "TOKEN", 1);
    }
    for (const m of text.matchAll(URL_TOKEN_RE)) {
      const v = m[1]!;
      add(m.index + m[0].length - v.length, v, "TOKEN", 1);
    }

    // 2. Emails (before hosts: an email contains a domain).
    for (const m of text.matchAll(EMAIL_RE)) {
      const local = m[1]!.toLowerCase();
      const domain = m[2]!;
      if (local === "git" || isKeptHost(domain)) continue;
      add(m.index, m[0], "EMAIL", 2);
    }

    // 3. Tailscale names: keep the .ts.net suffix so the text still reads right.
    for (const m of text.matchAll(TAILNET_RE)) {
      const name = m[1]!.slice(0, -1);
      if (isKeptHost(`${name}.ts.net`)) continue;
      add(m.index, name, "TAILNET", 3);
    }

    // 4. MAC addresses, then IPs.
    for (const m of text.matchAll(MAC_RE)) {
      const v = m[0].toLowerCase();
      if (v === "00:00:00:00:00:00" || v === "ff:ff:ff:ff:ff:ff" || v === "00-00-00-00-00-00" || v === "ff-ff-ff-ff-ff-ff") continue;
      add(m.index, m[0], "MAC", 4);
    }
    for (const m of text.matchAll(IPV4_RE)) {
      if (isIPv4Kept(m[0])) continue;
      add(m.index, m[0], "IP", 5);
    }
    for (const m of text.matchAll(IPV6_RE)) {
      const v = m[0];
      if (v === "::" || v === "::1" || !isIPv6(v) || isIPv6Doc(v)) continue;
      add(m.index, v, "IP", 5);
    }

    // 5. Context that names a user or host: home paths, prompts, config keys.
    for (const m of text.matchAll(HOME_RE)) {
      const name = m[1]!;
      if (GENERIC_USERS.has(name.toLowerCase())) continue;
      add(m.index + m[0].length - name.length, name, "USER", 6);
      this.learnedUsers.add(name);
    }
    for (const m of text.matchAll(PROMPT_RE)) {
      const user = m[1]!;
      const host = m[2]!;
      if (NOT_HOSTS.has(host.toLowerCase())) continue;
      if (!GENERIC_USERS.has(user.toLowerCase())) {
        add(m.index, user, "USER", 6);
        this.learnedUsers.add(user);
      }
      if (!GENERIC_HOSTS.has(host.toLowerCase())) {
        add(m.index + user.length + 1, host, "HOST", 6);
        this.learnedHosts.add(host);
      }
    }
    for (const re of [KV_HOST_RE, SSH_HOST_RE]) {
      for (const m of text.matchAll(re)) {
        const host = m[1]!;
        if (GENERIC_HOSTS.has(host.toLowerCase()) || NOT_HOSTS.has(host.toLowerCase())) continue;
        const offset = m[0].lastIndexOf(host);
        add(m.index + offset, host, "HOST", 6);
        this.learnedHosts.add(host);
      }
    }

    // 6. Fully qualified names.
    for (const m of text.matchAll(FQDN_RE)) {
      const name = m[0];
      const tld = m[1]!.toLowerCase();
      if (!TLDS.has(tld)) continue;
      const labels = name.split(".").length;
      if (labels < 3 && AMBIGUOUS_TLDS.has(tld)) continue;
      if (isKeptHost(name)) continue;
      if (looksLikeCode(name, text.charAt(m.index + name.length))) continue;
      add(m.index, name, "HOST", 7);
    }

    // 7. Every other mention of a user or host learned above, anywhere.
    const users = wordRe([...this.learnedUsers].filter((u) => u.length >= 3));
    if (users) for (const m of text.matchAll(users)) add(m.index, m[0], "USER", 8);
    const hosts = wordRe([...this.learnedHosts].filter((h) => h.length >= 3));
    if (hosts) for (const m of text.matchAll(hosts)) add(m.index, m[0], "HOST", 8);

    const ignored = ignoredRanges(text);
    if (ignored.length === 0) return out;
    return out.filter((c) => !ignored.some(([a, b]) => c.start < b && c.end > a));
  }
}

/**
 * Ranges a scan should skip: any line holding "pasteproof-ignore", and
 * blocks between "pasteproof-ignore-start" and "pasteproof-ignore-end".
 */
export function ignoredRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  if (!text.includes(MARK)) return ranges;
  let blockStart = -1;
  let pos = 0;
  for (const line of text.split("\n")) {
    const end = pos + line.length;
    const opens = line.includes(MARK_START);
    const closes = line.includes(MARK_END);
    if (opens && !closes) {
      if (blockStart < 0) blockStart = pos;
    } else if (closes && !opens && blockStart >= 0) {
      ranges.push([blockStart, end]);
      blockStart = -1;
    } else if (blockStart < 0 && line.includes(MARK)) {
      ranges.push([pos, end]);
    }
    pos = end + 1;
  }
  if (blockStart >= 0) ranges.push([blockStart, text.length]);
  return ranges;
}

// Built by concatenation so this file does not mark itself.
const MARK = "pasteproof-" + "ignore";
const MARK_START = MARK + "-start";
const MARK_END = MARK + "-end";

function normalize(kind: Kind, value: string): string {
  if (kind === "MAC") return value.toLowerCase().replace(/-/g, ":");
  if (kind === "TOKEN") return value;
  return value.toLowerCase();
}

function pickNonOverlapping(candidates: Candidate[], length: number): Candidate[] {
  const sorted = [...candidates].sort(
    (a, b) => a.priority - b.priority || b.end - b.start - (a.end - a.start) || a.start - b.start,
  );
  const taken = new Uint8Array(length);
  const chosen: Candidate[] = [];
  outer: for (const c of sorted) {
    for (let i = c.start; i < c.end; i++) if (taken[i]) continue outer;
    taken.fill(1, c.start, c.end);
    chosen.push(c);
  }
  return chosen.sort((a, b) => a.start - b.start);
}

/** Scrub one text with a fresh placeholder map. */
export function scrub(text: string, options: ScrubOptions = {}): ScrubResult {
  return new Scrubber(options).scrub(text);
}
