#!/usr/bin/env node

// src/replacements.ts
function resolveReplacements(entries, today) {
  const index = new Map(entries.map((e) => [e.provider + ":" + e.model_id, e]));
  return entries.map((e) => {
    const seen = /* @__PURE__ */ new Set([e.model_id]);
    let id = e.replacement;
    for (let depth = 0; id && depth < 10; depth++) {
      if (seen.has(id)) break;
      seen.add(id);
      const next = index.get(e.provider + ":" + id);
      if (!next || next.shutdown_date > today) return { ...e, replacement: id };
      id = next.replacement;
    }
    return { ...e, replacement: null };
  });
}

// src/run.ts
import { appendFileSync, readFileSync as readFileSync2 } from "node:fs";
import { join as join3, resolve as resolve2 } from "node:path";

// src/bundle.ts
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// src/verify.ts
import { createPublicKey, verify } from "node:crypto";
var ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
var SignatureError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "SignatureError";
  }
};
function loadPublicKey(input2) {
  const text = input2.trim();
  if (!text) throw new SignatureError("No public key configured: cannot verify the feed bundle.");
  let key;
  if (text.includes("BEGIN PUBLIC KEY")) {
    key = createPublicKey(text);
  } else if (/^[0-9a-fA-F]{64}$/.test(text)) {
    key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(text, "hex")]),
      format: "der",
      type: "spki"
    });
  } else {
    throw new SignatureError("Public key must be PEM or 64 hex characters.");
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new SignatureError(`Public key is ${key.asymmetricKeyType}, expected ed25519.`);
  }
  return key;
}
function verifySignature(data, signatureB64, key) {
  const sig = Buffer.from(signatureB64.trim(), "base64");
  if (sig.length !== 64) return false;
  try {
    return verify(null, data, key, sig);
  } catch {
    return false;
  }
}
function verifyAndParse(data, signatureB64, key) {
  if (!verifySignature(data, signatureB64, key)) {
    throw new SignatureError("Feed bundle signature is invalid. Refusing to use unverified data.");
  }
  const parsed = JSON.parse(data.toString("utf8"));
  if (!parsed || typeof parsed.generated_at !== "string" || !Array.isArray(parsed.deprecations) || !Array.isArray(parsed.licence_flips)) {
    throw new SignatureError("Feed bundle has an unexpected shape.");
  }
  if (!String(parsed.schema_version ?? "").startsWith("1.")) {
    throw new SignatureError(`Unsupported bundle schema version ${parsed.schema_version}.`);
  }
  parsed.last_verified ??= {};
  return parsed;
}

// src/bundle.ts
var EMBEDDED_PUBLIC_KEY = true ? "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA/0h8nbgWCicReQnSZnhSQTs3cl9zOkOGQkny+h913ZU=\n-----END PUBLIC KEY-----" : "";
function signatureUrlFor(bundleUrl) {
  const u = new URL(bundleUrl);
  u.pathname = u.pathname.endsWith(".json") ? u.pathname.replace(/\.json$/, ".sig") : `${u.pathname}.sig`;
  return u.toString();
}
async function fetchBytes(url, fetchImpl, licenceKey) {
  const headers = {};
  if (licenceKey) headers.authorization = `Bearer ${licenceKey}`;
  const res = await fetchImpl(url, { headers, redirect: "follow" });
  if (!res.ok) throw new Error(`Could not download ${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
function resolvePublicKeyInput(input2) {
  const v = input2.trim();
  if (!v || v.includes("BEGIN PUBLIC KEY") || /^[0-9a-fA-F]{64}$/.test(v)) return v;
  return existsSync(v) ? readFileSync(v, "utf8") : v;
}
async function loadVerifiedBundle(opts) {
  const key = loadPublicKey(resolvePublicKeyInput(opts.publicKey) || EMBEDDED_PUBLIC_KEY);
  let data;
  let sig;
  let source;
  if (opts.bundlePath) {
    const path = resolve(opts.bundlePath);
    data = readFileSync(path);
    const sigPath = path.endsWith(".json") ? path.replace(/\.json$/, ".sig") : join(dirname(path), "bundle.sig");
    sig = readFileSync(sigPath, "utf8");
    source = path;
  } else {
    const fetchImpl = opts.fetchImpl ?? fetch;
    data = await fetchBytes(opts.bundleUrl, fetchImpl, opts.licenceKey);
    sig = (await fetchBytes(signatureUrlFor(opts.bundleUrl), fetchImpl, opts.licenceKey)).toString("utf8");
    source = opts.bundleUrl;
  }
  if (!sig.trim()) throw new SignatureError("Feed bundle signature is empty.");
  return { bundle: verifyAndParse(data, sig, key), source };
}

// src/report.ts
function escapeData(s) {
  return s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}
function escapeProperty(s) {
  return escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
}
function annotation(f) {
  const props = [];
  if (f.file) props.push(`file=${escapeProperty(f.file)}`);
  if (f.line) props.push(`line=${f.line}`);
  if (f.col) props.push(`col=${f.col}`);
  props.push(`title=${escapeProperty(`${f.rule} ${f.title}`)}`);
  return `::${f.level} ${props.join(",")}::${escapeData(`${f.message} ${f.docsUrl}`)}`;
}
var LEVEL_ORDER = { error: 0, warning: 1, notice: 2 };
function sortFindings(findings) {
  return [...findings].sort(
    (a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0) || a.subject.localeCompare(b.subject)
  );
}
function pad(s, n) {
  return s.length > n ? `${s.slice(0, n - 1)}~` : s.padEnd(n);
}
function renderTable(findings) {
  if (!findings.length) return "Tripwire: no findings.";
  const rows = sortFindings(findings).map((f) => [
    f.level.toUpperCase(),
    f.rule,
    f.file ? `${f.file}:${f.line ?? 1}` : "-",
    f.subject,
    f.message
  ]);
  const head = ["LEVEL", "RULE", "LOCATION", "SUBJECT", "DETAIL"];
  const widths = [7, 6, 40, 34, 0].map(
    (w, i) => i === 4 ? 0 : Math.min(w, Math.max(head[i].length, ...rows.map((r) => r[i].length)))
  );
  const fmt = (r) => r.map((c, i) => i === 4 ? c : pad(c, widths[i])).join("  ");
  const sep2 = widths.map((w, i) => "-".repeat(i === 4 ? 6 : w)).join("  ");
  return [fmt(head), sep2, ...rows.map(fmt)].join("\n");
}
function mdEscape(s) {
  return s.replace(/\|/g, "\\|").replace(/</g, "&lt;");
}
function renderSummary(findings, meta) {
  const counts = countLevels(findings);
  const lines = [
    "## Tripwire report",
    "",
    `Scanned ${meta.filesScanned} source files and ${meta.lockfilesScanned} lockfiles on the runner. Feed signature verified (generated ${meta.generatedAt}).`,
    "",
    `**${counts.error} error(s), ${counts.warning} warning(s), ${counts.notice} notice(s)**`,
    ""
  ];
  if (findings.length) {
    lines.push("| Level | Rule | Location | Subject | Detail |", "| --- | --- | --- | --- | --- |");
    for (const f of sortFindings(findings)) {
      const loc = f.file ? `\`${mdEscape(f.file)}:${f.line ?? 1}\`` : "-";
      lines.push(
        `| ${f.level} | ${f.rule} | ${loc} | \`${mdEscape(f.subject)}\` | ${mdEscape(f.message)} [docs](${f.docsUrl}) |`
      );
    }
  } else {
    lines.push("No referenced models or pinned dependencies are affected.");
  }
  return `${lines.join("\n")}
`;
}
function countLevels(findings) {
  const c = { error: 0, warning: 0, notice: 0 };
  for (const f of findings) c[f.level]++;
  return c;
}

// src/semver.ts
function parse(v) {
  const clean = v.trim().replace(/^[v=]+/, "").split("+")[0];
  const dash = clean.indexOf("-");
  const main2 = dash >= 0 ? clean.slice(0, dash) : clean;
  let pre = dash >= 0 ? clean.slice(dash + 1) : "";
  const nums = [];
  for (const part of main2.split(".")) {
    const m = /^(\d+)(.*)$/.exec(part);
    if (!m) {
      pre ||= part;
      break;
    }
    nums.push(Number(m[1]));
    if (m[2]) {
      pre ||= m[2];
      break;
    }
  }
  return { nums, pre };
}
function compareVersions(a, b) {
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i++) {
    const x = pa.nums[i] ?? 0;
    const y = pb.nums[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

// src/scan/lockfiles.ts
function normaliseName(ecosystem, name) {
  const n = name.trim();
  if (ecosystem === "pypi") return n.toLowerCase().replace(/[-_.]+/g, "-");
  if (ecosystem === "crates") return n.toLowerCase().replace(/_/g, "-");
  return n;
}
function lineOf(text, needle, from = 0) {
  const idx = text.indexOf(needle, from);
  return idx < 0 ? 1 : text.slice(0, idx).split("\n").length;
}
function parsePackageLock(text, file) {
  const doc = JSON.parse(text);
  const out = [];
  if (doc.packages) {
    for (const [path, meta] of Object.entries(doc.packages)) {
      if (!path || !meta?.version || meta.link) continue;
      const idx = path.lastIndexOf("node_modules/");
      if (idx < 0) continue;
      const name = path.slice(idx + "node_modules/".length);
      out.push({ ecosystem: "npm", name, version: meta.version, file, line: lineOf(text, `"${path}"`) });
    }
    return out;
  }
  const walkDeps = (deps) => {
    for (const [name, meta] of Object.entries(deps ?? {})) {
      if (meta?.version && !String(meta.version).includes(":")) {
        out.push({ ecosystem: "npm", name, version: meta.version, file, line: lineOf(text, `"${name}"`) });
      }
      walkDeps(meta?.dependencies);
    }
  };
  walkDeps(doc.dependencies);
  return out;
}
function splitNameSpec(spec) {
  const s = spec.trim().replace(/^["']|["']$/g, "");
  const at = s.indexOf("@", 1);
  return at > 0 ? s.slice(0, at) : s;
}
function parseYarnLock(text, file) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let names = [];
  let headerLine = 0;
  lines.forEach((raw, i) => {
    if (!raw.trim() || raw.trimStart().startsWith("#")) return;
    if (!raw.startsWith(" ") && raw.trimEnd().endsWith(":")) {
      const header = raw.trimEnd().slice(0, -1);
      if (header === "__metadata") {
        names = [];
        return;
      }
      names = [...new Set(header.split(",").map(splitNameSpec).filter(Boolean))];
      headerLine = i + 1;
      return;
    }
    const m = /^\s{2}version:?\s+"?([^"\s]+)"?/.exec(raw);
    if (m && names.length) {
      for (const name of names) out.push({ ecosystem: "npm", name, version: m[1], file, line: headerLine });
      names = [];
    }
  });
  return out;
}
function parsePnpmLock(text, file) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  let inSection = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    if (/^(packages|snapshots):\s*$/.test(raw)) {
      inSection = true;
      return;
    }
    if (/^\S/.test(raw)) {
      inSection = false;
      return;
    }
    if (!inSection) return;
    const m = /^ {2}(['"]?)(\/?[^\s'"]+)\1:\s*$/.exec(raw);
    if (!m) return;
    let key = m[2].replace(/^\//, "").replace(/\(.*$/, "");
    let name;
    let version;
    const at = key.lastIndexOf("@");
    if (at > 0) {
      name = key.slice(0, at);
      version = key.slice(at + 1);
    } else {
      const slash = key.lastIndexOf("/");
      if (slash <= 0) return;
      name = key.slice(0, slash);
      version = key.slice(slash + 1);
    }
    key = `${name}@${version}`;
    if (!/^\d/.test(version) || seen.has(key)) return;
    seen.add(key);
    out.push({ ecosystem: "npm", name, version, file, line: i + 1 });
  });
  return out;
}
var REQ_RE = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*===?\s*([A-Za-z0-9.!+_-]+)/;
function parseRequirements(text, file) {
  const out = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.split(" #")[0].split(";")[0].trim();
    if (!line || line.startsWith("#") || line.startsWith("-")) return;
    const m = REQ_RE.exec(line);
    if (m) out.push({ ecosystem: "pypi", name: m[1], version: m[2], file, line: i + 1 });
  });
  return out;
}
function parsePyproject(text, file) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let section = "";
  let inDepsArray = false;
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const sec = /^\[([^\]]+)\]\s*$/.exec(line);
    if (sec) {
      section = sec[1];
      inDepsArray = false;
      return;
    }
    if (section === "project" && /^(dependencies)\s*=\s*\[/.test(line)) inDepsArray = true;
    if (section === "project.optional-dependencies" && /=\s*\[/.test(line)) inDepsArray = true;
    if (inDepsArray || section === "dependency-groups") {
      for (const m of line.matchAll(/["']([^"']+)["']/g)) {
        const dep = REQ_RE.exec(m[1]);
        if (dep) out.push({ ecosystem: "pypi", name: dep[1], version: dep[2], file, line: i + 1 });
      }
      if (line.includes("]")) inDepsArray = false;
      return;
    }
    if (/^tool\.poetry\.(dev-)?dependencies$|^tool\.poetry\.group\.[^.]+\.dependencies$/.test(section)) {
      const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/.exec(line);
      if (!m || m[1].toLowerCase() === "python") return;
      const spec = (m[2] ?? m[3] ?? "").trim().replace(/^==\s*/, "");
      if (/^\d[\w.!+-]*$/.test(spec)) out.push({ ecosystem: "pypi", name: m[1], version: spec, file, line: i + 1 });
    }
  });
  return out;
}
function parsePackageTables(text, file, ecosystem) {
  const out = [];
  let name = null;
  let nameLine = 0;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "[[package]]") {
      name = null;
      return;
    }
    const n = /^name\s*=\s*"([^"]+)"/.exec(line);
    if (n) {
      name = n[1];
      nameLine = i + 1;
      return;
    }
    const v = /^version\s*=\s*"([^"]+)"/.exec(line);
    if (v && name) {
      out.push({ ecosystem, name, version: v[1], file, line: nameLine });
      name = null;
    }
  });
  return out;
}
function parseLockfile(file, text) {
  const base = file.split("/").pop() ?? file;
  if (base === "package-lock.json" || base === "npm-shrinkwrap.json") return parsePackageLock(text, file);
  if (base === "yarn.lock") return parseYarnLock(text, file);
  if (base === "pnpm-lock.yaml") return parsePnpmLock(text, file);
  if (base === "pyproject.toml") return parsePyproject(text, file);
  if (base === "poetry.lock") return parsePackageTables(text, file, "pypi");
  if (base === "Cargo.lock") return parsePackageTables(text, file, "crates");
  if (/^requirements[\w.-]*\.txt$/.test(base)) return parseRequirements(text, file);
  return [];
}
function matchLicenceFlips(deps, flips) {
  const byPkg = /* @__PURE__ */ new Map();
  for (const f of flips) {
    const key = `${f.ecosystem}:${normaliseName(f.ecosystem, f.package)}`;
    const list = byPkg.get(key) ?? [];
    list.push(f);
    byPkg.set(key, list);
  }
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const dep of deps) {
    const key = `${dep.ecosystem}:${normaliseName(dep.ecosystem, dep.name)}`;
    const candidates2 = (byPkg.get(key) ?? []).filter((f) => compareVersions(dep.version, f.to_version) >= 0);
    if (!candidates2.length) continue;
    candidates2.sort((a, b) => compareVersions(b.to_version, a.to_version));
    const flip = candidates2[0];
    const dedupe = `${dep.file}:${key}:${dep.version}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    out.push({ dep, flip });
  }
  return out;
}

// src/scan/models.ts
var TOKEN_RE = /[A-Za-z0-9_][A-Za-z0-9_.:@/-]*/g;
var REGION_PREFIX = /^(us|eu|apac|global|us-gov)\./;
var QUOTES = /* @__PURE__ */ new Set(['"', "'", "`"]);
var PROVIDER_HINTS = {
  openai: /openai/i,
  anthropic: /anthropic|cla\x75de/i,
  google: /gemini|vertex|google/i,
  aws_bedrock: /bedrock/i,
  azure_openai: /azure/i,
  mistral: /mistral/i,
  cohere: /cohere/i
};
function buildModelIndex(entries) {
  const exact = /* @__PURE__ */ new Map();
  for (const e of entries) {
    const list = exact.get(e.model_id) ?? [];
    list.push(e);
    exact.set(e.model_id, list);
  }
  return { exact };
}
function isAmbiguousId(id) {
  return !/\d/.test(id);
}
function candidates(token) {
  const trimmed = token.replace(/[.:@/-]+$/, "");
  const primary = [token, trimmed];
  const noRegion = trimmed.replace(REGION_PREFIX, "");
  if (noRegion !== trimmed) primary.push(noRegion);
  const segments = trimmed.split(/[/]/).flatMap((s) => [s, ...s.split(":")]);
  return [.../* @__PURE__ */ new Set([...primary, ...segments.filter(Boolean)])];
}
function scanText(text, index) {
  const out = [];
  const lines = text.split(/\r?\n/);
  const hintCache = /* @__PURE__ */ new Map();
  const fileMentions = (p) => {
    if (!hintCache.has(p)) hintCache.set(p, PROVIDER_HINTS[p].test(text));
    return hintCache.get(p);
  };
  lines.forEach((lineText, i) => {
    const seen = /* @__PURE__ */ new Set();
    for (const m of lineText.matchAll(TOKEN_RE)) {
      const token = m[0];
      const start = m.index ?? 0;
      for (const cand of candidates(token)) {
        const entries = index.exact.get(cand);
        if (!entries) continue;
        for (const entry of entries) {
          if (isAmbiguousId(cand)) {
            const before = lineText[start - 1];
            const after = lineText[start + token.length];
            const quoted = token === cand && QUOTES.has(before) && before === after;
            if (!quoted || !fileMentions(entry.provider)) continue;
          }
          const key = `${entry.provider}:${cand}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ entry, line: i + 1, col: start + Math.max(0, token.indexOf(cand)) + 1, text: cand });
        }
        break;
      }
    }
  });
  return out;
}

// src/severity.ts
var RULES = {
  TW001: "Model past shutdown date",
  TW002: "Model shutdown approaching",
  TW003: "Model shutdown scheduled",
  TW101: "Dependency licence change",
  TW102: "Dependency licence change (informational)",
  TW900: "Feed signature invalid",
  TW901: "Feed bundle is stale",
  TW910: "Licence key required",
  TW911: "Licence key invalid"
};
var DAY_MS = 864e5;
function utcDay(iso) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}
function daysUntil(today, date) {
  return Math.round((utcDay(date) - utcDay(today)) / DAY_MS);
}
function todayUtc(now = /* @__PURE__ */ new Date()) {
  return now.toISOString().slice(0, 10);
}
function parseWarnDays(input2) {
  const days = input2.split(",").map((s) => Number.parseInt(s.trim(), 10)).filter((n) => Number.isFinite(n) && n > 0);
  return [...new Set(days.length ? days : [90, 30, 7])].sort((a, b) => a - b);
}
function classifyDeprecation(entry, today, warnDays, failOnShutdown) {
  const days = daysUntil(today, entry.shutdown_date);
  if (days <= 0) {
    return { rule: "TW001", level: failOnShutdown ? "error" : "warning", days, window: null };
  }
  const sorted = [...warnDays].sort((a, b) => a - b);
  const window = sorted.find((w) => days <= w);
  if (window !== void 0) return { rule: "TW002", level: "warning", days, window };
  return { rule: "TW003", level: "notice", days, window: null };
}
function classifyLicenceFlip(flip, failOnLicenceFlip) {
  if (flip.severity === "info") return { rule: "TW102", level: "notice" };
  return { rule: "TW101", level: failOnLicenceFlip ? "error" : "warning" };
}
function describeDays(days) {
  if (days === 0) return "today";
  if (days < 0) return `${-days} day${days === -1 ? "" : "s"} ago`;
  return `in ${days} day${days === 1 ? "" : "s"}`;
}

// src/walk.ts
import { readdirSync, statSync } from "node:fs";
import { join as join2, relative, sep } from "node:path";
var SKIP_DIRS = /* @__PURE__ */ new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "coverage",
  ".terraform",
  ".tox",
  ".mypy_cache"
]);
var SOURCE_EXTENSIONS = /* @__PURE__ */ new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".ipynb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".kts",
  ".scala",
  ".rb",
  ".php",
  ".cs",
  ".swift",
  ".ex",
  ".exs",
  ".yaml",
  ".yml",
  ".json",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".env",
  ".properties",
  ".tf",
  ".hcl",
  ".sh",
  ".md",
  ".mdx"
]);
var SOURCE_FILENAMES = /* @__PURE__ */ new Set([".env.example", ".env.sample", ".env.template", "Dockerfile"]);
var LOCKFILE_NAMES = /* @__PURE__ */ new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "requirements.txt",
  "pyproject.toml",
  "poetry.lock",
  "Cargo.lock"
]);
var MAX_FILE_BYTES = 2 * 1024 * 1024;
function isSource(name) {
  if (SOURCE_FILENAMES.has(name)) return true;
  if (/^requirements.*\.txt$/.test(name)) return false;
  const extensionStart = name.lastIndexOf(".");
  return extensionStart >= 0 && SOURCE_EXTENSIONS.has(name.slice(extensionStart).toLowerCase());
}
function isLockfile(name) {
  return LOCKFILE_NAMES.has(name) || /^requirements[\w.-]*\.txt$/.test(name);
}
function walk(root) {
  const out = { sources: [], lockfiles: [] };
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = join2(dir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) stack.push(full);
        continue;
      }
      if (!ent.isFile()) continue;
      const rel = relative(root, full).split(sep).join("/");
      const lock = isLockfile(ent.name);
      const src = isSource(ent.name) && !/(^|\/)(package-lock|npm-shrinkwrap)\.json$/.test(rel);
      if (!lock && !src) continue;
      try {
        if (statSync(full).size > MAX_FILE_BYTES && !lock) continue;
      } catch {
        continue;
      }
      if (lock) out.lockfiles.push(rel);
      if (src) out.sources.push(rel);
    }
  }
  out.sources.sort();
  out.lockfiles.sort();
  return out;
}

// src/run.ts
function input(env, name, fallback = "") {
  const v = env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`];
  return v === void 0 || v.trim() === "" ? fallback : v.trim();
}
function bool(v) {
  return ["true", "1", "yes", "on"].includes(v.toLowerCase());
}
function configFromEnv(env) {
  const workspace = env.GITHUB_WORKSPACE || process.cwd();
  return {
    licenceKey: input(env, "licence-key"),
    bundleUrl: input(env, "bundle-url", "https://api.tripwireci.com/feed/bundle.json"),
    bundlePath: input(env, "bundle-path"),
    publicKey: input(env, "public-key"),
    apiUrl: input(env, "api-url", "https://api.tripwireci.com").replace(/\/+$/, ""),
    warnDays: parseWarnDays(input(env, "warn-days", "90,30,7")),
    failOnShutdown: bool(input(env, "fail-on-shutdown", "true")),
    failOnLicenceFlip: bool(input(env, "fail-on-licence-flip", "true")),
    scanPath: resolve2(workspace, input(env, "scan-path", ".")),
    docsBaseUrl: input(env, "docs-base-url", "https://tripwireci.com").replace(/\/+$/, ""),
    today: env.TRIPWIRE_TODAY || todayUtc()
  };
}
function modelSlug(provider, modelId) {
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `${slug(provider)}-${slug(modelId)}`;
}
function ruleDocs(cfg, rule) {
  return `${cfg.docsBaseUrl}/docs/#${rule.toLowerCase()}`;
}
function repoIsPrivate(env) {
  if (!env.GITHUB_EVENT_PATH) return null;
  try {
    const ev = JSON.parse(readFileSync2(env.GITHUB_EVENT_PATH, "utf8"));
    return typeof ev?.repository?.private === "boolean" ? ev.repository.private : null;
  } catch {
    return null;
  }
}
async function checkLicence(cfg, env, fetchImpl = fetch) {
  if (cfg.bundlePath) return { findings: [], status: "skipped (offline bundle)" };
  const isPrivate = repoIsPrivate(env);
  if (!isPrivate && !cfg.licenceKey) return { findings: [], status: "free (public repository)" };
  const docsUrl = `${cfg.docsBaseUrl}/docs/#private-repositories`;
  if (!cfg.licenceKey) {
    return {
      status: "missing",
      findings: [{
        rule: "TW910",
        level: "error",
        kind: "licence-key",
        subject: "licence-key",
        title: RULES.TW910,
        docsUrl,
        message: "This repository is private. Add a Solo or Team licence key as the licence-key input."
      }]
    };
  }
  try {
    const res = await fetchImpl(`${cfg.apiUrl}/verify?key=${encodeURIComponent(cfg.licenceKey)}`);
    const body = await res.json();
    if (body.valid) return { findings: [], status: `valid (${body.plan ?? "paid"})` };
    return {
      status: "invalid",
      findings: [{
        rule: "TW911",
        level: isPrivate ? "error" : "warning",
        kind: "licence-key",
        subject: "licence-key",
        title: RULES.TW911,
        docsUrl,
        message: `Licence key was rejected (status: ${body.status ?? "unknown"}).`
      }]
    };
  } catch {
    return { findings: [], status: "unverified (API unreachable)" };
  }
}
function scanRepository(root, bundle, cfg) {
  const { sources, lockfiles } = walk(root);
  const index = buildModelIndex(resolveReplacements(bundle.deprecations, cfg.today));
  const findings = [];
  for (const file of sources) {
    let text;
    try {
      text = readFileSync2(join3(root, file), "utf8");
    } catch {
      continue;
    }
    for (const m of scanText(text, index)) {
      const e = m.entry;
      const v = classifyDeprecation(e, cfg.today, cfg.warnDays, cfg.failOnShutdown);
      const replacement = e.replacement ? ` Migrate to ${e.replacement}.` : " For alternatives, see provider migration guide.";
      const when = v.rule === "TW001" ? `reached its shutdown date on ${e.shutdown_date} (${describeDays(v.days)})` : `shuts down on ${e.shutdown_date} (${describeDays(v.days)}${v.window ? `, inside the ${v.window}-day window` : ""})`;
      findings.push({
        rule: v.rule,
        level: v.level,
        kind: "model",
        subject: m.text,
        file,
        line: m.line,
        col: m.col,
        title: RULES[v.rule],
        message: `${e.model_id} (${e.provider}) ${when}.${replacement}`,
        docsUrl: `${cfg.docsBaseUrl}/models/${modelSlug(e.provider, e.model_id)}/`
      });
    }
  }
  const deps = [];
  for (const file of lockfiles) {
    try {
      deps.push(...parseLockfile(file, readFileSync2(join3(root, file), "utf8")));
    } catch {
    }
  }
  for (const { dep, flip } of matchLicenceFlips(deps, bundle.licence_flips)) {
    const v = classifyLicenceFlip(flip, cfg.failOnLicenceFlip);
    findings.push({
      rule: v.rule,
      level: v.level,
      kind: "licence",
      subject: `${dep.name}@${dep.version}`,
      file: dep.file,
      line: dep.line,
      title: RULES[v.rule],
      message: `${dep.name} ${dep.version} (${flip.ecosystem}) is at or past ${flip.to_version}, where the licence changed ${flip.from_licence} -> ${flip.to_licence} (${flip.severity}). Last version under ${flip.from_licence}: ${flip.from_version}.` + (flip.notes?.includes("file needs review") ? " Licence file needs review." : ""),
      docsUrl: `${cfg.docsBaseUrl}/licences/${modelSlug(flip.ecosystem, flip.package)}/${encodeURIComponent(flip.to_version)}/`
    });
  }
  return { findings, filesScanned: sources.length, lockfilesScanned: lockfiles.length, dependencies: deps };
}
async function run(env, opts) {
  const cfg = configFromEnv(env);
  const log = opts.log;
  const findings = [];
  const licence = await checkLicence(cfg, env, opts.fetchImpl);
  findings.push(...licence.findings);
  let bundle;
  let source;
  try {
    ({ bundle, source } = await loadVerifiedBundle({
      bundleUrl: cfg.bundleUrl,
      bundlePath: cfg.bundlePath,
      publicKey: cfg.publicKey,
      licenceKey: cfg.licenceKey,
      fetchImpl: opts.fetchImpl
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const f = {
      rule: "TW900",
      level: "error",
      kind: "bundle",
      subject: "bundle",
      title: RULES.TW900,
      message,
      docsUrl: ruleDocs(cfg, "TW900")
    };
    if (!(err instanceof SignatureError)) f.title = "Feed unavailable";
    if (opts.annotations) log(annotation(f));
    log(`Tripwire: ${message}`);
    return { exitCode: 1, findings: [...findings, f], summary: "" };
  }
  const age = -daysUntil(cfg.today, bundle.generated_at.slice(0, 10));
  if (age > 7) {
    findings.push({
      rule: "TW901",
      level: "warning",
      kind: "bundle",
      subject: "bundle",
      title: RULES.TW901,
      message: `Feed bundle was generated ${age} days ago (${bundle.generated_at}).`,
      docsUrl: ruleDocs(cfg, "TW901")
    });
  }
  const result = scanRepository(cfg.scanPath, bundle, cfg);
  findings.push(...result.findings);
  log(`Tripwire: feed verified (${source}, generated ${bundle.generated_at}); licence: ${licence.status}`);
  log(renderTable(findings));
  if (opts.annotations) {
    for (const f of findings) if (f.level !== "notice" || f.file) log(annotation(f));
  }
  const summary = renderSummary(findings, {
    generatedAt: bundle.generated_at,
    source,
    filesScanned: result.filesScanned,
    lockfilesScanned: result.lockfilesScanned,
    today: cfg.today
  });
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  const counts = countLevels(findings);
  if (env.GITHUB_OUTPUT) {
    appendFileSync(
      env.GITHUB_OUTPUT,
      `errors=${counts.error}
warnings=${counts.warning}
findings=${findings.length}
`
    );
  }
  return { exitCode: counts.error > 0 ? 1 : 0, findings, summary };
}

// src/cli.ts
var FLAGS = [
  "licence-key",
  "bundle-url",
  "bundle-path",
  "public-key",
  "api-url",
  "warn-days",
  "fail-on-shutdown",
  "fail-on-licence-flip",
  "scan-path",
  "docs-base-url"
];
var HELP = `tripwire-scan: check a repository for model shutdowns and dependency licence changes.

Usage: tripwire-scan [path] [--bundle-path FILE | --bundle-url URL] [options]

Options:
${FLAGS.map((f) => `  --${f} <value>`).join("\n")}
  --today YYYY-MM-DD     evaluate dates as of this day
  --help

Everything runs locally. Only the signed feed bundle is downloaded.`;
function argvToEnv(argv, base) {
  const env = { ...base };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      env.__HELP = "1";
      continue;
    }
    if (arg.startsWith("--")) {
      const [flag, inline] = arg.slice(2).split(/=(.*)/s, 2);
      const value = inline ?? argv[++i] ?? "";
      if (flag === "today") env.TRIPWIRE_TODAY = value;
      else if (FLAGS.includes(flag)) env[`INPUT_${flag.toUpperCase()}`] = value;
      else throw new Error(`Unknown option --${flag}`);
      continue;
    }
    env["INPUT_SCAN-PATH"] = arg;
  }
  return env;
}
async function main() {
  const env = argvToEnv(process.argv.slice(2), process.env);
  if (env.__HELP) {
    console.log(HELP);
    return;
  }
  env.GITHUB_WORKSPACE ??= process.cwd();
  const outcome = await run(env, {
    annotations: env.GITHUB_ACTIONS === "true",
    log: (line) => console.log(line)
  });
  process.exitCode = outcome.exitCode;
}
main().catch((err) => {
  console.error(`tripwire-scan: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 2;
});
export {
  argvToEnv
};
