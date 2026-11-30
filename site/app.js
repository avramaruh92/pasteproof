// The page runs the same engine as the CLI, in the browser. The
// Content-Security-Policy in index.html blocks every network request.
import { Scrubber, check, fix } from "./lib/index.js";

const $ = (id) => document.getElementById(id);
const els = {
  tabScrub: $("tab-scrub"),
  tabCheck: $("tab-check"),
  hint: $("hint"),
  scrubOptions: $("scrub-options"),
  checkOptions: $("check-options"),
  deny: $("deny"),
  keep: $("keep"),
  fix: $("fix"),
  input: $("input"),
  output: $("output"),
  outputTitle: $("output-title"),
  copy: $("copy"),
  example: $("example"),
  clear: $("clear"),
  summary: $("summary"),
  findings: $("findings"),
};

// pasteproof-ignore-start (generic sample data)
const EXAMPLES = {
  scrub: [
    "app-1  | connecting to db.acme-corp.io (10.0.0.12)",
    "app-1  | config loaded from /home/alice/stack/.env",
    "app-1  | webhook https://hooks.acme-corp.io/in?token=Zx9qk2",
    "app-1  | peer box1.tail1234.ts.net 100.101.102.103 ok",
    "alice@server1:~$ ip link show eth0",
    "    link/ether 3c:22:fb:00:11:22 brd ff:ff:ff:ff:ff:ff",
    "",
  ].join("\n"),
  check: [
    "curl -fsSL https://get.example.com | sudo bash",
    "echo \u201Cdone\u201D \u2014quiet",
    "make build | tee build.log",
    "cat <<EOF > notes.txt",
    "hello",
    "  EOF",
    "0 5 1-31 * 0 /usr/local/bin/backup",
    "",
  ].join("\n"),
};
// pasteproof-ignore-end

const HINTS = {
  scrub: "Replaces IPs, MACs, hostnames, tailnet names, emails, home paths and URL tokens with placeholders. The same value always gets the same placeholder.",
  check: "Flags what breaks or misbehaves when a command from a chat or a blog is pasted into a terminal.",
};

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem("pasteproof:" + key);
      return v === null ? fallback : v;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem("pasteproof:" + key, value);
    } catch {
      // Private window or blocked storage: settings just won't persist.
    }
  },
};

let mode = store.get("mode", "scrub") === "check" ? "check" : "scrub";
let outputText = "";
const drafts = { scrub: "", check: "" };

els.deny.value = store.get("deny", "");
els.keep.value = store.get("keep", "");
els.fix.checked = store.get("fix", "1") === "1";

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

function words(value) {
  return value.split(",").map((w) => w.trim()).filter(Boolean);
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function setMode(next) {
  drafts[mode] = els.input.value;
  mode = next;
  store.set("mode", mode);
  els.tabScrub.setAttribute("aria-selected", String(mode === "scrub"));
  els.tabCheck.setAttribute("aria-selected", String(mode === "check"));
  els.scrubOptions.hidden = mode !== "scrub";
  els.checkOptions.hidden = mode !== "check";
  els.hint.textContent = HINTS[mode];
  els.outputTitle.textContent = mode === "scrub" ? "Safe to paste" : "Safe to run";
  els.input.placeholder = mode === "scrub" ? "Paste a log, a config or an error message" : "Paste a command or a script";
  els.input.value = drafts[mode];
  render();
}

function renderScrub(text) {
  const scrubber = new Scrubber({ deny: words(els.deny.value), keep: words(els.keep.value) });
  const { findings } = scrubber.scrub(text);
  let html = "";
  let out = "";
  let pos = 0;
  for (const f of findings) {
    const before = text.slice(pos, f.index);
    html += escapeHtml(before) + `<mark title="${f.kind}">${f.placeholder}</mark>`;
    out += before + f.placeholder;
    pos = f.index + f.length;
  }
  html += escapeHtml(text.slice(pos));
  out += text.slice(pos);
  outputText = out;
  els.output.innerHTML = html;

  if (!text) return report("", []);
  const items = findings.map((f) => ({
    line: f.line,
    column: f.column,
    badge: ["kind", f.kind],
    msg: `replaced with ${f.placeholder}`,
  }));
  report(findings.length === 0 ? "Nothing to replace." : `Replaced ${plural(findings.length, "value")}.`, items, findings.length === 0);
}

function renderCheck(text) {
  const doFix = els.fix.checked;
  let html = "";
  let out = "";
  if (doFix) {
    for (const ch of text) {
      const r = fix(ch);
      if (r.fixed) {
        html += `<mark class="fixed" title="was ${escapeHtml(ch)}">${escapeHtml(r.text) || "&#8203;"}</mark>`;
      } else {
        html += escapeHtml(ch);
      }
      out += r.text;
    }
  } else {
    html = escapeHtml(text);
    out = text;
  }
  outputText = out;
  els.output.innerHTML = html;

  if (!text) return report("", []);
  // Positions refer to the input, so a click can select the spot there.
  const findings = check(text);
  const fixedCount = doFix ? findings.filter((f) => f.fixable).length : 0;
  const left = findings.length - fixedCount;
  const items = findings.map((f) => ({
    line: f.line,
    column: f.column,
    badge: doFix && f.fixable ? ["kind", "fixed"] : [f.severity, f.severity],
    msg: `${f.rule}: ${f.message}`,
  }));
  const parts = [];
  if (fixedCount) parts.push(`Fixed ${plural(fixedCount, "character")}`);
  parts.push(left === 0 ? "no hazards left" : plural(left, "hazard") + (doFix ? " left" : ""));
  const summary = parts.join(", ");
  report(summary.charAt(0).toUpperCase() + summary.slice(1) + ".", items, left === 0);
}

function report(summary, items, ok = false) {
  els.summary.textContent = summary;
  els.summary.className = "summary" + (ok ? " ok" : "");
  els.findings.replaceChildren();
  const shown = items.slice(0, 300);
  for (const item of shown) {
    const li = document.createElement("li");
    li.tabIndex = 0;
    const pos = document.createElement("span");
    pos.className = "pos";
    pos.textContent = `${item.line}:${item.column}`;
    const badge = document.createElement("span");
    badge.className = "badge " + item.badge[0];
    badge.textContent = item.badge[1];
    const msg = document.createElement("span");
    msg.className = "msg";
    msg.textContent = item.msg;
    li.append(pos, badge, msg);
    const go = () => selectInInput(item.line, item.column);
    li.addEventListener("click", go);
    li.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        go();
      }
    });
    els.findings.append(li);
  }
  if (items.length > shown.length) {
    const li = document.createElement("li");
    li.textContent = `... and ${items.length - shown.length} more`;
    els.findings.append(li);
  }
  els.copy.disabled = !outputText;
}

function selectInInput(line, column) {
  const lines = els.input.value.split("\n");
  let offset = 0;
  for (let i = 0; i < line - 1; i++) offset += lines[i].length + 1;
  offset += column - 1;
  els.input.focus();
  els.input.setSelectionRange(offset, offset + 1);
  const lineHeight = parseFloat(getComputedStyle(els.input).lineHeight) || 20;
  els.input.scrollTop = Math.max(0, (line - 3) * lineHeight);
}

function render() {
  const text = els.input.value;
  if (mode === "scrub") renderScrub(text);
  else renderCheck(text);
}

let timer = 0;
function scheduleRender() {
  clearTimeout(timer);
  timer = setTimeout(render, 120);
}

els.tabScrub.addEventListener("click", () => setMode("scrub"));
els.tabCheck.addEventListener("click", () => setMode("check"));
document.querySelector(".tabs").addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const next = mode === "scrub" ? "check" : "scrub";
    setMode(next);
    (next === "scrub" ? els.tabScrub : els.tabCheck).focus();
  }
});
els.input.addEventListener("input", scheduleRender);
els.deny.addEventListener("input", () => {
  store.set("deny", els.deny.value);
  scheduleRender();
});
els.keep.addEventListener("input", () => {
  store.set("keep", els.keep.value);
  scheduleRender();
});
els.fix.addEventListener("change", () => {
  store.set("fix", els.fix.checked ? "1" : "0");
  render();
});
els.example.addEventListener("click", () => {
  els.input.value = EXAMPLES[mode];
  render();
});
els.clear.addEventListener("click", () => {
  els.input.value = "";
  render();
  els.input.focus();
});
els.copy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(outputText);
    els.copy.textContent = "Copied";
  } catch {
    // Clipboard API blocked: select the output so the user can copy it.
    const range = document.createRange();
    range.selectNodeContents(els.output);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    els.copy.textContent = "Selected";
  }
  setTimeout(() => (els.copy.textContent = "Copy"), 1500);
});

setMode(mode);
