#!/usr/bin/env node
// Scan what git would commit for credentials and personal data. Matches are always redacted.
//   node .claude/skills/secrets-review/scan.mjs            tracked + untracked-not-ignored files (the default)
//   node .claude/skills/secrets-review/scan.mjs --staged   only lines added in the staged diff
//   node .claude/skills/secrets-review/scan.mjs --history  every line ever added in any commit, plus author emails
// Exit code 1 if any HIGH finding. To accept a known-safe line, put "secrets-allow" in a comment on it.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const mode = process.argv.includes('--history') ? 'history' : process.argv.includes('--staged') ? 'staged' : 'tree';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });

// HIGH = a credential. WARN = personal data or a likely secret that needs a human look.
const RULES = [
  ['HIGH', 'Anthropic API key', /sk-ant-[A-Za-z0-9_-]{20,}/g],
  ['HIGH', 'OpenAI API key', /\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g],
  ['HIGH', 'Stripe secret/restricted key', /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g],
  ['HIGH', 'Stripe webhook secret', /\bwhsec_[A-Za-z0-9]{16,}/g],
  ['HIGH', 'AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['HIGH', 'GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g],
  ['HIGH', 'Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['HIGH', 'Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['HIGH', 'npm token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['HIGH', 'Private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['HIGH', 'JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  ['HIGH', 'Connection string with password', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"`]+:[^\s@'"`]{3,}@[^\s'"`]+/gi],
  ['HIGH', 'Hard-coded secret assignment', /\b(?:secret|passw(?:or)?d|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)\w*["']?\s*[:=]\s*["'`][^"'`\s]{12,}["'`]/gi],
  ['HIGH', 'Filled-in secret in env file', /^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|PASSWORD|API_KEY|TOKEN|PRIVATE_KEY)[A-Z0-9_]*\s*=\s*\S{8,}/gm, /(^|\/)\.env(\.|$)|\.env$/],
  ['WARN', 'Personal tenant/host (Auth0, Okta, Supabase, Firebase)', /\b[a-z0-9-]+\.(?:(?:us|eu|au|jp)\.)?auth0\.com\b|\b[a-z0-9-]+\.okta\.com\b|\b[a-z0-9]{20}\.supabase\.co\b|\b[a-z0-9-]+\.firebaseio\.com\b/gi],
  ['WARN', 'Email address', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
  ['WARN', 'Home-directory path with a user name', /\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s'"`]+|\/(?:Users|home)\/(?!runner\b|node\b|user\b|you\b)[a-z0-9._-]+/gi],
];
const SAFE_EMAIL = /@(?:example\.(?:com|org|net)|[a-z0-9.-]+\.(?:test|example|invalid|localhost)|users\.noreply\.github\.com|anthropic\.com)$/i;
const SAFE_VALUE = /^(?:x+|\*+|changeme|your[-_].*|<.*>|\$\{.*\}|placeholder.*|example.*|dummy.*|test.*|fake.*|redacted)$/i;
// Files that must never be committed, whatever they contain.
const BAD_FILES = /(^|\/)(?:\.env(?:\.(?!example$)[^/]+)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|id_(?:rsa|ed25519|ecdsa)|credentials\.json|service-account.*\.json|\.npmrc|\.netrc|\.pgpass)$/i;

const redact = (s) => (s.length <= 8 ? '*'.repeat(s.length) : `${s.slice(0, 4)}…(${s.length} chars)`);
const findings = [];

function scanLine(file, lineNo, line) {
  if (/secrets-allow/.test(line)) return;
  for (const [level, name, re, onlyFiles] of RULES) {
    if (onlyFiles && !onlyFiles.test(file)) continue;
    for (const m of line.matchAll(re)) {
      const hit = m[0];
      if (name === 'Email address' && (SAFE_EMAIL.test(hit) || line[m.index - 1] === ':')) continue; // user:pass@host is a URL
      if (name.startsWith('Hard-coded') || name.startsWith('Filled-in')) {
        const value = hit.split(/[:=]/).slice(1).join('=').trim().replace(/^["'`]|["'`]$/g, '');
        // Real secrets mix letters and digits; plain words like 'new-password' are UI strings.
        if (SAFE_VALUE.test(value) || !/\d/.test(value) || !/[A-Za-z]/.test(value) || /process\.env|import\.meta|\$\{/.test(line)) continue;
      }
      if (name.startsWith('Personal tenant') && /^(?:your|my|example|tenant|acme|yourcompany)[-.]/i.test(hit)) continue;
      if (name.startsWith('Connection string') && /:\/\/[^:]+:(?:password|pass|pw|secret|\*+|x+|<[^>]+>|\$\{[^}]+\})@/i.test(hit)) continue;
      findings.push({ level, name, where: `${file}:${lineNo}`, hit: redact(hit) });
    }
  }
}

function scanText(file, text) {
  if (text.includes('\0')) return; // binary
  text.split(/\r?\n/).forEach((line, i) => scanLine(file, i + 1, line));
}

function checkFileName(file, where = file) {
  if (BAD_FILES.test(file)) findings.push({ level: 'HIGH', name: 'File that should never be committed', where, hit: file.split('/').pop() });
}

if (mode === 'tree') {
  const files = git('ls-files', '--cached', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean);
  for (const f of files) {
    checkFileName(f);
    let st;
    try { st = statSync(f); } catch { continue; } // deleted in the working tree
    if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
    scanText(f, readFileSync(f, 'utf8'));
  }
  console.log(`Scanned ${files.length} committable files.`);
} else {
  // Parse a unified diff and scan only added lines.
  const diff = mode === 'staged'
    ? git('diff', '--cached', '--no-color', '--unified=0', '--no-ext-diff')
    : (() => { try { return git('log', '--all', '-p', '--no-color', '--unified=0', '--format=commit %H'); } catch { return ''; } })();
  let file = null, commit = '', lineNo = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('commit ')) { commit = line.slice(7, 15); continue; }
    if (line.startsWith('+++ ')) { file = line.slice(4).replace(/^b\//, ''); if (file !== '/dev/null') checkFileName(file, commit ? `${file} @${commit}` : file); continue; }
    const h = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (h) { lineNo = Number(h[1]); continue; }
    if (file && line.startsWith('+')) { scanLine(commit ? `${file} @${commit}` : file, lineNo, line.slice(1)); lineNo++; }
  }
  if (mode === 'history') {
    try {
      for (const e of new Set(git('log', '--all', '--format=%ae%n%ce').split('\n').filter(Boolean))) {
        if (!SAFE_EMAIL.test(e) && !/^noreply@github\.com$/i.test(e)) findings.push({ level: 'WARN', name: 'Author/committer email in history', where: 'git log', hit: redact(e) });
      }
    } catch { /* no commits yet */ }
  }
  console.log(mode === 'staged' ? 'Scanned the staged diff.' : 'Scanned all history.');
}

// Identity the next commit will carry (personal email leaks via commit metadata, not files).
try {
  const email = git('config', 'user.email').trim();
  if (email && !SAFE_EMAIL.test(email)) findings.push({ level: 'WARN', name: 'git user.email is not a noreply address', where: 'git config', hit: redact(email) });
} catch { /* unset */ }

const order = { HIGH: 0, WARN: 1 };
findings.sort((a, b) => order[a.level] - order[b.level] || a.where.localeCompare(b.where));
for (const f of findings) console.log(`${f.level.padEnd(4)}  ${f.name.padEnd(46)}  ${f.where}  ${f.hit}`);
const high = findings.filter((f) => f.level === 'HIGH').length;
console.log(findings.length ? `\n${high} high, ${findings.length - high} warnings.` : 'No findings.');
process.exit(high ? 1 : 0);
