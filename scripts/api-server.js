#!/usr/bin/env node
/**
 * API SERVER — REST API for Cost Data
 * 
 * Exposes all Pro features via HTTP endpoints for integration
 * with external dashboards, Grafana, Datadog, or custom tools.
 * 
 * Usage: node api-server.js [--port=8090] [--token=secret]
 * 
 * Endpoints:
 *   GET  /api/v1/status          — Current cost status
 *   GET  /api/v1/budget          — Budget status + forecast
 *   GET  /api/v1/anomalies       — Active anomalies
 *   GET  /api/v1/routing         — Routing stats
 *   GET  /api/v1/health          — Provider health
 *   GET  /api/v1/history?days=N  — Cost history
 *   GET  /api/v1/roi             — ROI calculation
 *   GET  /api/v1/team            — Team cost allocation
 *   POST /api/v1/budget/set      — Set budget limits
 *   POST /api/v1/classify        — Classify a request
 *   GET  /api/v1/export/csv      — Export all data as CSV
 *   GET  /api/v1/export/json     — Export all data as JSON
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const C = { BOLD: '\x1b[1m', RESET: '\x1b[0m', GREEN: '\x1b[0;32m', CYAN: '\x1b[0;36m', YELLOW: '\x1b[1;33m' };

const BASE = process.env.HOME || '/root';
const STATE_FILES = {
  budget: path.join(BASE, '.openclaw/budget-state.json'),
  anomaly: path.join(BASE, '.openclaw/anomaly-state.json'),
  router: path.join(BASE, '.openclaw/router-training.json'),
  routerStats: path.join(BASE, '.openclaw/router-stats.json'),
  team: path.join(BASE, '.openclaw/team-state.json'),
  session: path.join(BASE, '.openclaw/session-optimizer-state.json'),
};

const MODEL_COSTS = {
  'claude-opus-4-6': 0.71, 'claude-sonnet-4-6': 0.53, 'claude-haiku-4-5': 0.15,
  'gpt-5.2': 0.44, 'o4-mini': 0.10, 'gemini-flash-latest': 0.04,
  'deepseek-v3.2': 0.04, 'grok-4': 0.50,
};

function loadJSON(filepath) {
  try { return JSON.parse(fs.readFileSync(filepath, 'utf-8')); }
  catch { return null; }
}

function findLog() {
  const candidates = [
    '/data/.openclaw/logs/openclaw.log',
    path.join(BASE, '.openclaw/logs/openclaw.log'),
  ];
  return candidates.find(f => fs.existsSync(f));
}

function getHistory(days = 7) {
  const logPath = findLog();
  if (!logPath) return { error: 'No log found', events: [] };
  
  const raw = fs.readFileSync(logPath, 'utf-8');
  const cutoff = Date.now() - (days * 86400000);
  const events = [];
  
  for (const line of raw.split('\n')) {
    const tsMatch = line.match(/(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)/);
    if (!tsMatch) continue;
    const ts = new Date(tsMatch[1]);
    if (ts.getTime() < cutoff) continue;
    
    for (const [model, cost] of Object.entries(MODEL_COSTS)) {
      if (line.includes(model)) {
        events.push({ timestamp: ts.toISOString(), model, cost, isHeartbeat: /heartbeat/i.test(line) });
        break;
      }
    }
  }
  
  const totalCost = events.reduce((s, e) => s + e.cost, 0);
  return { totalCost, events: events.length, data: events };
}

function handleRequest(req, res, authToken) {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;
  
  // Auth check
  if (authToken) {
    const token = req.headers['authorization']?.replace('Bearer ', '') || parsed.query.token;
    if (token !== authToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
  }
  
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  
  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }
  
  let response;
  
  switch (pathname) {
    case '/api/v1/status': {
      const budget = loadJSON(STATE_FILES.budget);
      const anomaly = loadJSON(STATE_FILES.anomaly);
      const history = getHistory(1);
      response = {
        timestamp: new Date().toISOString(),
        todaySpend: budget?.spending?.today || history.totalCost,
        todayRequests: history.events,
        anomalies: anomaly?.anomalyCount || { high: 0, medium: 0 },
        status: 'ok'
      };
      break;
    }
    
    case '/api/v1/budget': {
      response = loadJSON(STATE_FILES.budget) || { error: 'No budget data. Run budget-enforcer.js first.' };
      break;
    }
    
    case '/api/v1/anomalies': {
      response = loadJSON(STATE_FILES.anomaly) || { error: 'No anomaly data. Run anomaly-detector.js first.' };
      break;
    }
    
    case '/api/v1/routing': {
      const stats = loadJSON(STATE_FILES.routerStats);
      const training = loadJSON(STATE_FILES.router);
      response = {
        stats: stats || { message: 'No routing stats yet' },
        lastTrained: training?.lastTrained,
        totalSamples: training?.totalSamples
      };
      break;
    }
    
    case '/api/v1/health': {
      // Read last health check results
      const healthFiles = fs.readdirSync('/tmp').filter(f => f.startsWith('provider-health-'));
      const latest = healthFiles.sort().pop();
      response = latest ? loadJSON(path.join('/tmp', latest)) : { message: 'Run provider-health.sh first' };
      break;
    }
    
    case '/api/v1/history': {
      const days = parseInt(parsed.query.days) || 7;
      response = getHistory(days);
      break;
    }
    
    case '/api/v1/roi': {
      const budget = loadJSON(STATE_FILES.budget);
      const monthSpend = budget?.spending?.thisMonth || 0;
      const stockMonthly = 50 * 0.71 * 30 + 48 * 0.71 * 30;
      const savings = stockMonthly - (monthSpend / new Date().getDate() * 30);
      response = {
        monthlySpend: monthSpend,
        projectedMonthly: (monthSpend / new Date().getDate() * 30).toFixed(2),
        stockMonthly: stockMonthly.toFixed(2),
        savings: savings.toFixed(2),
        savingsPercent: ((savings / stockMonthly) * 100).toFixed(1),
        toolCost: 1000,
        paybackDays: Math.ceil(1000 / (savings / 30))
      };
      break;
    }
    
    case '/api/v1/team': {
      response = loadJSON(STATE_FILES.team) || { team: [], message: 'No team data. Run team-manager.js first.' };
      break;
    }
    
    case '/api/v1/export/json': {
      response = {
        budget: loadJSON(STATE_FILES.budget),
        anomaly: loadJSON(STATE_FILES.anomaly),
        router: loadJSON(STATE_FILES.routerStats),
        team: loadJSON(STATE_FILES.team),
        history: getHistory(30),
        exportedAt: new Date().toISOString()
      };
      break;
    }
    
    case '/api/v1/export/csv': {
      const history = getHistory(30);
      let csv = 'timestamp,model,cost,isHeartbeat\n';
      for (const e of history.data || []) {
        csv += `${e.timestamp},${e.model},${e.cost},${e.isHeartbeat}\n`;
      }
      res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename=cost-data.csv' });
      res.end(csv);
      return;
    }
    
    default:
      response = {
        api: 'Cost Optimizer Pro',
        version: '1.0',
        endpoints: [
          'GET  /api/v1/status',
          'GET  /api/v1/budget',
          'GET  /api/v1/anomalies',
          'GET  /api/v1/routing',
          'GET  /api/v1/health',
          'GET  /api/v1/history?days=N',
          'GET  /api/v1/roi',
          'GET  /api/v1/team',
          'GET  /api/v1/export/csv',
          'GET  /api/v1/export/json',
        ]
      };
  }
  
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(response, null, 2));
}

function main() {
  const args = process.argv.slice(2);
  const portMatch = args.find(a => a.startsWith('--port='));
  const tokenMatch = args.find(a => a.startsWith('--token='));
  const port = portMatch ? parseInt(portMatch.split('=')[1]) : 8090;
  const token = tokenMatch ? tokenMatch.split('=')[1] : null;
  
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Cost Optimizer Pro — API Server\n`);
    console.log(`Usage: node api-server.js [--port=8090] [--token=secret]\n`);
    console.log(`Endpoints:`);
    console.log(`  GET  /api/v1/status      Current cost status`);
    console.log(`  GET  /api/v1/budget      Budget status + forecast`);
    console.log(`  GET  /api/v1/anomalies   Active anomalies`);
    console.log(`  GET  /api/v1/routing     Routing stats`);
    console.log(`  GET  /api/v1/health      Provider health`);
    console.log(`  GET  /api/v1/history     Cost history (?days=N)`);
    console.log(`  GET  /api/v1/roi         ROI calculation`);
    console.log(`  GET  /api/v1/team        Team allocation`);
    console.log(`  GET  /api/v1/export/csv  Export as CSV`);
    console.log(`  GET  /api/v1/export/json Export as JSON`);
    return;
  }
  
  const server = http.createServer((req, res) => handleRequest(req, res, token));
  
  server.listen(port, () => {
    console.log(`${C.BOLD}╔══════════════════════════════════════════╗${C.RESET}`);
    console.log(`${C.BOLD}║  🌐 Cost Optimizer Pro — API Server     ║${C.RESET}`);
    console.log(`${C.BOLD}╚══════════════════════════════════════════╝${C.RESET}`);
    console.log();
    console.log(`  ${C.GREEN}✅ Listening on http://localhost:${port}${C.RESET}`);
    console.log(`  ${token ? `  Auth: Bearer ${token}` : '  Auth: none (add --token=secret)'}`);
    console.log();
    console.log(`  Try: curl http://localhost:${port}/api/v1/status`);
  });
}

main();
