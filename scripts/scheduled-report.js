#!/usr/bin/env node
/**
 * SCHEDULED REPORT — Rich HTML/Markdown Reports via Webhook
 * 
 * Generates comprehensive cost reports and sends them to
 * Discord, Slack, email webhook, or saves as HTML/PDF.
 * 
 * Usage: node scheduled-report.js <webhook-url> [--format=discord|slack|html|markdown]
 *        node scheduled-report.js --save=report.html
 *        node scheduled-report.js --cron-template
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const MODEL_COSTS = {
  'claude-opus-4-6': 0.71, 'claude-sonnet-4-6': 0.53, 'claude-haiku-4-5': 0.15,
  'gpt-5.2': 0.44, 'gpt-5.2-pro': 0.80, 'o4-mini': 0.10,
  'gemini-3.1-pro-preview': 0.20, 'gemini-flash-latest': 0.04,
  'grok-4': 0.50, 'grok-4-1-fast': 0.30, 'grok-3-mini': 0.08,
  'deepseek-v3.2': 0.04,
};

function findLog() {
  const candidates = [
    '/data/.openclaw/logs/openclaw.log',
    path.join(process.env.HOME || '/root', '.openclaw/logs/openclaw.log'),
  ];
  return candidates.find(f => fs.existsSync(f));
}

function analyzeWeek(logPath) {
  const events = [];
  if (!logPath || !fs.existsSync(logPath)) return { events, error: 'No log found' };
  
  const raw = fs.readFileSync(logPath, 'utf-8');
  const cutoff = Date.now() - (7 * 86400000);
  
  for (const line of raw.split('\n')) {
    const tsMatch = line.match(/(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)/);
    if (!tsMatch) continue;
    const ts = new Date(tsMatch[1]);
    if (ts.getTime() < cutoff) continue;
    
    for (const [model, cost] of Object.entries(MODEL_COSTS)) {
      if (line.includes(model)) {
        events.push({ ts, model, cost, isHeartbeat: /heartbeat/i.test(line), day: ts.toISOString().split('T')[0] });
        break;
      }
    }
  }
  
  const totalCost = events.reduce((s, e) => s + e.cost, 0);
  const hbEvents = events.filter(e => e.isHeartbeat);
  const realEvents = events.filter(e => !e.isHeartbeat);
  const hbCost = hbEvents.reduce((s, e) => s + e.cost, 0);
  const realCost = realEvents.reduce((s, e) => s + e.cost, 0);
  
  const byModel = {};
  for (const e of events) {
    if (!byModel[e.model]) byModel[e.model] = { count: 0, cost: 0 };
    byModel[e.model].count++;
    byModel[e.model].cost += e.cost;
  }
  
  const byDay = {};
  for (const e of events) {
    if (!byDay[e.day]) byDay[e.day] = { count: 0, cost: 0 };
    byDay[e.day].count++;
    byDay[e.day].cost += e.cost;
  }
  
  const stockCost = events.length * 0.71;
  const savings = stockCost - totalCost;
  
  return {
    events, totalCost, hbCost, realCost,
    totalRequests: events.length,
    heartbeats: hbEvents.length,
    realRequests: realEvents.length,
    byModel, byDay,
    stockCost, savings,
    savingsPercent: stockCost > 0 ? ((savings / stockCost) * 100).toFixed(1) : 0,
    projected: (totalCost / 7 * 30).toFixed(2)
  };
}

function formatDiscord(data) {
  const topModels = Object.entries(data.byModel)
    .sort((a, b) => b[1].cost - a[1].cost)
    .slice(0, 5)
    .map(([m, d]) => `\`${m}\` — ${d.count} req ($${d.cost.toFixed(2)})`)
    .join('\n');
  
  return {
    embeds: [{
      title: '🔋 Weekly Cost Report',
      color: data.savings > 0 ? 0x3fb950 : 0xf85149,
      fields: [
        { name: '💰 Total Spent', value: `$${data.totalCost.toFixed(2)}`, inline: true },
        { name: '📉 Savings', value: `$${data.savings.toFixed(2)} (${data.savingsPercent}%)`, inline: true },
        { name: '📊 Projected Monthly', value: `$${data.projected}`, inline: true },
        { name: '🔄 Requests', value: `${data.totalRequests} total\n${data.realRequests} real + ${data.heartbeats} heartbeats`, inline: true },
        { name: '❤️ Heartbeat Cost', value: `$${data.hbCost.toFixed(2)} (${data.heartbeats > 0 ? ((data.hbCost/data.totalCost)*100).toFixed(0) : 0}% of total)`, inline: true },
        { name: '📈 vs Stock OpenClaw', value: `Would've cost $${data.stockCost.toFixed(2)} on Opus`, inline: true },
        { name: '🏆 Top Spenders', value: topModels || 'No data' },
      ],
      footer: { text: 'Cost Optimizer Pro • Generated ' + new Date().toISOString() },
    }]
  };
}

function formatSlack(data) {
  return {
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: '🔋 Weekly Cost Report' } },
      { type: 'section', fields: [
        { type: 'mrkdwn', text: `*💰 Total:* $${data.totalCost.toFixed(2)}` },
        { type: 'mrkdwn', text: `*📉 Saved:* $${data.savings.toFixed(2)} (${data.savingsPercent}%)` },
        { type: 'mrkdwn', text: `*📊 Projected:* $${data.projected}/mo` },
        { type: 'mrkdwn', text: `*🔄 Requests:* ${data.totalRequests}` },
      ]},
      { type: 'divider' },
      { type: 'context', elements: [
        { type: 'mrkdwn', text: `Cost Optimizer Pro • ${new Date().toISOString()}` }
      ]}
    ]
  };
}

function formatMarkdown(data) {
  let md = `# 🔋 Weekly Cost Report\n\n`;
  md += `**Period:** Last 7 days | **Generated:** ${new Date().toISOString()}\n\n`;
  md += `| Metric | Value |\n|--------|-------|\n`;
  md += `| Total Spent | $${data.totalCost.toFixed(2)} |\n`;
  md += `| Savings vs Stock | $${data.savings.toFixed(2)} (${data.savingsPercent}%) |\n`;
  md += `| Projected Monthly | $${data.projected} |\n`;
  md += `| Total Requests | ${data.totalRequests} |\n`;
  md += `| Heartbeat Cost | $${data.hbCost.toFixed(2)} |\n\n`;
  
  md += `## Top Models\n\n`;
  for (const [model, d] of Object.entries(data.byModel).sort((a, b) => b[1].cost - a[1].cost)) {
    md += `- **${model}** — ${d.count} requests ($${d.cost.toFixed(2)})\n`;
  }
  
  md += `\n## Daily Breakdown\n\n`;
  for (const [day, d] of Object.entries(data.byDay).sort()) {
    md += `- ${day}: ${d.count} requests ($${d.cost.toFixed(2)})\n`;
  }
  
  return md;
}

function formatHTML(data) {
  return `<!DOCTYPE html>
<html><head><title>Weekly Cost Report</title>
<style>body{font-family:sans-serif;max-width:700px;margin:40px auto;color:#e6edf3;background:#0d1117;padding:20px}
.card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:16px;margin:12px 0}
.grid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px}
.big{font-size:28px;font-weight:700}.green{color:#3fb950}.label{color:#8b949e;font-size:13px}
table{width:100%;border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid #30363d;text-align:left}
th{color:#8b949e;font-size:12px;text-transform:uppercase}</style></head>
<body><h1>🔋 Weekly Cost Report</h1>
<div class="grid">
<div class="card"><div class="label">Total Spent</div><div class="big">$${data.totalCost.toFixed(2)}</div></div>
<div class="card"><div class="label">Savings</div><div class="big green">$${data.savings.toFixed(2)}</div><div class="label">${data.savingsPercent}% vs stock</div></div>
<div class="card"><div class="label">Projected Monthly</div><div class="big">$${data.projected}</div></div>
</div>
<div class="card"><h3>Requests: ${data.totalRequests}</h3><p>${data.realRequests} real + ${data.heartbeats} heartbeats</p></div>
<div class="card"><h3>Top Models</h3><table><tr><th>Model</th><th>Requests</th><th>Cost</th></tr>
${Object.entries(data.byModel).sort((a,b)=>b[1].cost-a[1].cost).map(([m,d])=>`<tr><td>${m}</td><td>${d.count}</td><td>$${d.cost.toFixed(2)}</td></tr>`).join('')}
</table></div>
<p style="color:#8b949e;font-size:12px;margin-top:20px">Cost Optimizer Pro • ${new Date().toISOString()}</p>
</body></html>`;
}

function sendWebhook(url, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const urlObj = new URL(url);
    const lib = urlObj.protocol === 'https:' ? https : http;
    
    const req = lib.request(urlObj, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function main() {
  const args = process.argv.slice(2);
  const webhookUrl = args.find(a => a.startsWith('http'));
  const formatMatch = args.find(a => a.startsWith('--format='));
  const format = formatMatch ? formatMatch.split('=')[1] : 'discord';
  const saveMatch = args.find(a => a.startsWith('--save='));
  
  const C = { BOLD: '\x1b[1m', RESET: '\x1b[0m', GREEN: '\x1b[0;32m', CYAN: '\x1b[0;36m', YELLOW: '\x1b[1;33m' };
  
  console.log(`${C.BOLD}╔══════════════════════════════════════════╗${C.RESET}`);
  console.log(`${C.BOLD}║  📧 Scheduled Report Generator          ║${C.RESET}`);
  console.log(`${C.BOLD}╚══════════════════════════════════════════╝${C.RESET}`);
  console.log();
  
  if (args.includes('--cron-template')) {
    console.log(`  Add to your OpenClaw cron:\n`);
    console.log(`  Daily report (9 AM UTC):`);
    console.log(`    node ${__filename} YOUR_WEBHOOK --format=discord\n`);
    console.log(`  Weekly report (Monday 9 AM UTC):`);
    console.log(`    schedule: { kind: "cron", expr: "0 9 * * 1" }`);
    console.log(`    payload: { kind: "agentTurn", message: "Run weekly cost report and send to webhook" }\n`);
    return;
  }
  
  const logPath = findLog();
  const data = analyzeWeek(logPath);
  
  console.log(`  Analyzed: ${data.totalRequests} requests over 7 days`);
  console.log(`  Total: $${data.totalCost.toFixed(2)} | Savings: $${data.savings.toFixed(2)} (${data.savingsPercent}%)`);
  console.log();
  
  if (saveMatch) {
    const savePath = saveMatch.split('=')[1];
    const ext = path.extname(savePath);
    let content;
    
    if (ext === '.html' || ext === '.htm') {
      content = formatHTML(data);
    } else {
      content = formatMarkdown(data);
    }
    
    fs.writeFileSync(savePath, content);
    console.log(`  ${C.GREEN}✅ Report saved: ${savePath}${C.RESET}`);
    return;
  }
  
  if (!webhookUrl) {
    console.log(`  ${C.YELLOW}No webhook URL provided.${C.RESET}`);
    console.log(`  Usage: node scheduled-report.js <webhook-url> [--format=discord|slack]`);
    console.log(`         node scheduled-report.js --save=report.html`);
    console.log(`         node scheduled-report.js --cron-template`);
    console.log();
    console.log(`  Preview (markdown):\n`);
    console.log(formatMarkdown(data));
    return;
  }
  
  let payload;
  switch (format) {
    case 'slack': payload = formatSlack(data); break;
    case 'discord': payload = formatDiscord(data); break;
    default: payload = formatDiscord(data);
  }
  
  try {
    const result = await sendWebhook(webhookUrl, payload);
    if (result.status >= 200 && result.status < 300) {
      console.log(`  ${C.GREEN}✅ Report sent to ${format} webhook${C.RESET}`);
    } else {
      console.log(`  ${C.YELLOW}⚠ Webhook returned ${result.status}: ${result.body.substring(0, 200)}${C.RESET}`);
    }
  } catch (e) {
    console.log(`  ${C.YELLOW}⚠ Failed to send: ${e.message}${C.RESET}`);
  }
}

main();
