#!/usr/bin/env node
/**
 * Scans the project for things that look like real API keys / tokens and
 * verifies that .env is ignored. Exits with code 1 when something is found.
 * Usage: npm run check:secrets
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp']);

const PATTERNS = [
  ['OpenAI/Anthropic-style key', /\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{20,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Private key block', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['Groq key', /\bgsk_[A-Za-z0-9]{20,}/],
];

const findings = [];

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) { walk(full); continue; }
    if (name === '.env' || SKIP_EXT.has(path.extname(name).toLowerCase()) || info.size > 2_000_000) continue;
    const rel = path.relative(root, full);
    readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
      for (const [label, re] of PATTERNS) if (re.test(line)) findings.push(`${rel}:${i + 1}  ${label}`);
    });
  }
}

walk(root);

const gitignore = existsSync(path.join(root, '.gitignore')) ? readFileSync(path.join(root, '.gitignore'), 'utf8') : '';
if (!/^\.env$/m.test(gitignore)) findings.push('.gitignore  does not ignore .env');

// Every non-empty value in .env.example must be a harmless placeholder/default, never a secret.
const example = path.join(root, '.env.example');
if (existsSync(example)) {
  readFileSync(example, 'utf8').split('\n').forEach((line, i) => {
    const m = line.match(/^([A-Z0-9_]*(?:KEY|TOKEN|SECRET)[A-Z0-9_]*)=(.+)$/);
    if (m && m[2].trim()) findings.push(`.env.example:${i + 1}  ${m[1]} must be empty`);
  });
}

if (findings.length) {
  console.error('Potential secrets found:\n  ' + findings.join('\n  '));
  process.exit(1);
}
console.log('check:secrets OK — no keys found, .env is ignored.');
