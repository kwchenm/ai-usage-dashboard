// 抓取 OpenAI / Anthropic / xAI 本月 API 花費，輸出 usage.json。Node 20+，無相依套件。
// 單一服務失敗不會讓整個流程失敗，錯誤會寫進該服務的 error 欄位。
import { writeFileSync } from 'node:fs';

const now = new Date();
const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const out = { updated: now.toISOString(), monthStart: monthStart.toISOString(), providers: {} };

async function getJson(url, headers) {
  const r = await fetch(url, { headers });
  const t = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status} ${t.slice(0, 200)}`);
  return JSON.parse(t);
}

async function run(name, keyVars, fn) {
  const missing = keyVars.filter((k) => !process.env[k]);
  if (missing.length) { out.providers[name] = { status: 'skipped', error: `未設定 secret：${missing.join(', ')}` }; return; }
  try { out.providers[name] = { status: 'ok', ...(await fn()) }; }
  catch (e) { out.providers[name] = { status: 'error', error: String(e.message || e) }; }
}

// OpenAI：GET /v1/organization/costs（需要 Admin key）
await run('openai', ['OPENAI_ADMIN_KEY'], async () => {
  const h = { Authorization: `Bearer ${process.env.OPENAI_ADMIN_KEY}` };
  let total = 0, page = '', daily = {};
  for (let i = 0; i < 20; i++) {
    const u = new URL('https://api.openai.com/v1/organization/costs');
    u.searchParams.set('start_time', String(Math.floor(monthStart / 1000)));
    u.searchParams.set('bucket_width', '1d');
    u.searchParams.set('limit', '31');
    if (page) u.searchParams.set('page', page);
    const j = await getJson(u, h);
    for (const b of j.data || []) {
      const day = new Date(b.start_time * 1000).toISOString().slice(0, 10);
      for (const r of b.results || []) { const v = Number(r.amount?.value || 0); total += v; daily[day] = (daily[day] || 0) + v; }
    }
    if (!j.has_more || !j.next_page) break;
    page = j.next_page;
  }
  return { currency: 'USD', monthToDate: round(total), daily };
});

// Anthropic：GET /v1/organizations/cost_report（需要 Admin key，sk-ant-admin...）
// 文件中 amount 為最小單位（美分）的十進位字串，所以除以 100。
await run('anthropic', ['ANTHROPIC_ADMIN_KEY'], async () => {
  const h = { 'x-api-key': process.env.ANTHROPIC_ADMIN_KEY, 'anthropic-version': '2023-06-01' };
  let total = 0, page = '', daily = {};
  for (let i = 0; i < 20; i++) {
    const u = new URL('https://api.anthropic.com/v1/organizations/cost_report');
    u.searchParams.set('starting_at', monthStart.toISOString().replace('.000Z', 'Z'));
    u.searchParams.set('bucket_width', '1d');
    u.searchParams.set('limit', '31');
    if (page) u.searchParams.set('page', page);
    const j = await getJson(u, h);
    for (const b of j.data || []) {
      const day = String(b.starting_at).slice(0, 10);
      for (const r of b.results || []) { const v = Number(r.amount || 0) / 100; total += v; daily[day] = (daily[day] || 0) + v; }
    }
    if (!j.has_more || !j.next_page) break;
    page = j.next_page;
  }
  return { currency: 'USD', monthToDate: round(total), daily };
});

// xAI：Management API（需要 Management key + Team ID）。回傳格式文件不一致，因此同時保留原始回應。
await run('xai', ['XAI_MANAGEMENT_KEY', 'XAI_TEAM_ID'], async () => {
  const h = { Authorization: `Bearer ${process.env.XAI_MANAGEMENT_KEY}` };
  const base = `https://management-api.x.ai/v1/billing/teams/${encodeURIComponent(process.env.XAI_TEAM_ID)}`;
  const res = { currency: 'USD' };
  const errs = [];
  for (const [k, p] of [['prepaidBalance', 'prepaid/balance'], ['invoicePreview', 'postpaid/invoice/preview']]) {
    try { res[k] = await getJson(`${base}/${p}`, h); } catch (e) { errs.push(`${p}: ${e.message}`); }
  }
  if (errs.length && errs.length === 2) throw new Error(errs.join(' | '));
  if (errs.length) res.warning = errs.join(' | ');
  return res;
});

function round(n) { return Math.round(n * 100) / 100; }
writeFileSync('usage.json', JSON.stringify(out, null, 1));
console.log(JSON.stringify(Object.fromEntries(Object.entries(out.providers).map(([k, v]) => [k, v.status + (v.error ? ' - ' + v.error : '')])), null, 1));
