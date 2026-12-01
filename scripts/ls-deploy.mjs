import { readFileSync } from 'node:fs';
function loadEnvFile() {
  const out = {};
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq < 0) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (v) out[k] = v;
  }
  return out;
}
const env = { ...process.env, ...loadEnvFile() };
const token = env.VERCEL_TOKEN;
const url = 'https://api.vercel.com/v6/deployments?projectId=english-daily&limit=5';
const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
console.log('status', res.status);
const text = await res.text();
try {
  const data = JSON.parse(text);
  const list = data.deployments || data;
  for (const d of list) console.log(d.uid, d.state, d.target, d.createdAt, (d.meta?.githubCommitSha||'').slice(0,8));
} catch { console.log(text.slice(0, 800)); }
