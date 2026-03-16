#!/usr/bin/env node
/**
 * ANOMALY DETECTOR — Spending Spike & Pattern Anomaly Detection
 * 
 * Uses statistical analysis (z-scores, moving averages) to detect:
 * - Sudden cost spikes (request cost > 2σ above mean)
 * - Runaway sessions (context growing faster than normal)
 * - Model loop detection (same model called repeatedly without user input)
 * - Unusual time-of-day patterns
 * - Heartbeat cost drift
 * 
 * Usage: node anomaly-detector.js [log-path] [--days=N] [--threshold=N] [--alert]
 */

const fs = require('fs');
const path = require('path');

const C = {
  BOLD: '\x1b[1m', RESET: '\x1b[0m',
  CYAN: '\x1b[0;36m', GREEN: '\x1b[0;32m', YELLOW: '\x1b[1;33m', RED: '\x1b[0;31m',
  DIM: '\x1b[2m', BG_RED: '\x1b[41m', BG_YELLOW: '\x1b[43m', WHITE: '\x1b[1;37m', BLACK: '\x1b[0;30m'
};

const STATE_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'anomaly-state.json');

const MODEL_COSTS = {
  'claude-opus-4-6': 0.71, 'claude-sonnet-4-6': 0.53, 'claude-haiku-4-5': 0.15,
  'gpt-5.2': 0.44, 'gpt-5.2-pro': 0.80, 'o4-mini': 0.10,
  'gemini-3.1-pro-preview': 0.20, 'gemini-flash-latest': 0.04,
  'grok-4': 0.50, 'grok-4-1-fast': 0.30, 'grok-3-mini': 0.08,
  'deepseek-v3.2': 0.04,
};

function findLog(explicit) {
  if (explicit && fs.existsSync(explicit)) return explicit;
  const candidates = [
    '/data/.openclaw/logs/openclaw.log',
    path.join(process.env.HOME || '/root', '.openclaw/logs/openclaw.log'),
    '/var/log/openclaw.log'
  ];
  return candidates.find(f => fs.existsSync(f));
}

function parseLog(logPath, days) {
  const raw = fs.readFileSync(logPath, 'utf-8');
  const lines = raw.split('\n');
  const cutoff = Date.now() - (days * 86400000);
  
  const events = [];
  
  for (const line of lines) {
    const tsMatch = line.match(/(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)/);
    if (!tsMatch) continue;
    
    const ts = new Date(tsMatch[1]);
    if (ts.getTime() < cutoff) continue;
    
    const isHeartbeat = /heartbeat|HEARTBEAT_OK/i.test(line);
    const isCompaction = /compact/i.test(line);
    
    let model = null;
    let cost = 0;
    for (const [m, c] of Object.entries(MODEL_COSTS)) {
      if (line.includes(m)) { model = m; cost = c; break; }
    }
    
    if (model || isCompaction) {
      events.push({
        timestamp: ts,
        hour: ts.getUTCHours(),
        dayOfWeek: ts.getUTCDay(),
        model,
        cost,
        isHeartbeat,
        isCompaction,
        line: line.substring(0, 200)
      });
    }
  }
  
  return events;
}

// Statistical functions
function mean(arr) { return arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0; }
function stddev(arr) {
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length || 1));
}
function zscore(value, arr) {
  const m = mean(arr);
  const s = stddev(arr);
  return s > 0 ? (value - m) / s : 0;
}

function detectAnomalies(events, threshold = 2.0) {
  const anomalies = [];
  
  if (events.length < 5) {
    return [{ type: 'insufficient-data', severity: 'info', message: `Only ${events.length} events found. Need 5+ for anomaly detection.` }];
  }
  
  // 1. Cost spike detection
  const costs = events.filter(e => e.cost > 0).map(e => e.cost);
  const avgCost = mean(costs);
  const costStd = stddev(costs);
  
  for (const event of events) {
    if (event.cost > 0) {
      const z = zscore(event.cost, costs);
      if (z > threshold) {
        anomalies.push({
          type: 'cost-spike',
          severity: 'high',
          timestamp: event.timestamp.toISOString(),
          message: `Cost spike: $${event.cost.toFixed(2)} (z=${z.toFixed(1)}, mean=$${avgCost.toFixed(2)})`,
          model: event.model,
          zscore: z
        });
      }
    }
  }
  
  // 2. Hourly distribution anomaly (unusual activity hours)
  const hourBuckets = {};
  for (const e of events) {
    hourBuckets[e.hour] = (hourBuckets[e.hour] || 0) + 1;
  }
  const hourCounts = Object.values(hourBuckets);
  const avgPerHour = mean(hourCounts);
  
  for (const [hour, count] of Object.entries(hourBuckets)) {
    const z = zscore(count, hourCounts);
    if (z > threshold && parseInt(hour) >= 23 || parseInt(hour) <= 5) {
      anomalies.push({
        type: 'unusual-hours',
        severity: 'medium',
        message: `Unusual activity at ${String(hour).padStart(2, '0')}:00 UTC — ${count} requests (avg: ${avgPerHour.toFixed(0)}/hour)`,
        hour: parseInt(hour),
        count,
        zscore: z
      });
    }
  }
  
  // 3. Rapid-fire detection (many requests in short time)
  const windows = [];
  for (let i = 1; i < events.length; i++) {
    const gap = events[i].timestamp - events[i-1].timestamp;
    if (gap < 5000 && gap > 0) { // < 5 seconds apart
      windows.push({
        timestamp: events[i].timestamp,
        gap,
        model: events[i].model
      });
    }
  }
  
  if (windows.length > 3) {
    const totalRapid = windows.length;
    const rapidCost = windows.reduce((s, w) => s + (MODEL_COSTS[w.model] || 0.1), 0);
    anomalies.push({
      type: 'rapid-fire',
      severity: 'high',
      message: `${totalRapid} rapid-fire requests (<5s apart) — possible loop or retry storm. Est cost: $${rapidCost.toFixed(2)}`,
      count: totalRapid,
      estimatedWaste: rapidCost
    });
  }
  
  // 4. Model loop detection (same model 10+ times without variation)
  let streak = 1;
  let streakModel = events[0]?.model;
  let maxStreak = 1;
  let maxStreakModel = streakModel;
  
  for (let i = 1; i < events.length; i++) {
    if (events[i].model === events[i-1].model && events[i].model) {
      streak++;
      if (streak > maxStreak) {
        maxStreak = streak;
        maxStreakModel = events[i].model;
      }
    } else {
      streak = 1;
    }
  }
  
  if (maxStreak >= 10) {
    anomalies.push({
      type: 'model-loop',
      severity: 'medium',
      message: `Model loop: ${maxStreakModel} used ${maxStreak} times consecutively`,
      model: maxStreakModel,
      count: maxStreak
    });
  }
  
  // 5. Heartbeat cost drift
  const heartbeats = events.filter(e => e.isHeartbeat);
  if (heartbeats.length >= 3) {
    const hbCosts = heartbeats.map(e => e.cost);
    const hbModels = [...new Set(heartbeats.map(e => e.model))];
    
    if (hbModels.length > 1) {
      anomalies.push({
        type: 'heartbeat-drift',
        severity: 'medium',
        message: `Heartbeats using ${hbModels.length} different models: ${hbModels.join(', ')}. Should use one cheap model.`,
        models: hbModels
      });
    }
    
    const expensiveHB = heartbeats.filter(e => e.cost > 0.15);
    if (expensiveHB.length > 0) {
      const totalWaste = expensiveHB.reduce((s, e) => s + e.cost - 0.04, 0);
      anomalies.push({
        type: 'expensive-heartbeats',
        severity: 'high',
        message: `${expensiveHB.length} heartbeats on expensive models (>$0.15). Wasted: $${totalWaste.toFixed(2)}`,
        count: expensiveHB.length,
        waste: totalWaste
      });
    }
  }
  
  // 6. Compaction frequency
  const compactions = events.filter(e => e.isCompaction);
  if (compactions.length >= 5) {
    // More than 5 compactions = sessions running too long
    anomalies.push({
      type: 'frequent-compaction',
      severity: 'medium',
      message: `${compactions.length} compaction events. Sessions are running too long — each compaction means context hit the limit. Reset earlier.`,
      count: compactions.length
    });
  }
  
  // 7. Daily spending variance
  const dailySpend = {};
  for (const e of events) {
    const day = e.timestamp.toISOString().split('T')[0];
    dailySpend[day] = (dailySpend[day] || 0) + e.cost;
  }
  const dailyAmounts = Object.values(dailySpend);
  if (dailyAmounts.length >= 3) {
    const avgDaily = mean(dailyAmounts);
    for (const [day, amount] of Object.entries(dailySpend)) {
      const z = zscore(amount, dailyAmounts);
      if (z > threshold) {
        anomalies.push({
          type: 'daily-spike',
          severity: 'high',
          message: `${day}: $${amount.toFixed(2)} spent (${z.toFixed(1)}σ above avg of $${avgDaily.toFixed(2)})`,
          date: day,
          amount,
          zscore: z
        });
      }
    }
  }
  
  return anomalies;
}

function main() {
  const args = process.argv.slice(2);
  const logArg = args.find(a => !a.startsWith('--'));
  const daysMatch = args.find(a => a.startsWith('--days='));
  const thresholdMatch = args.find(a => a.startsWith('--threshold='));
  const days = daysMatch ? parseInt(daysMatch.split('=')[1]) : 7;
  const threshold = thresholdMatch ? parseFloat(thresholdMatch.split('=')[1]) : 2.0;
  
  console.log(`${C.BOLD}╔══════════════════════════════════════════╗${C.RESET}`);
  console.log(`${C.BOLD}║  🔍 Anomaly Detector — Spending Alerts  ║${C.RESET}`);
  console.log(`${C.BOLD}╚══════════════════════════════════════════╝${C.RESET}`);
  console.log();
  
  const logPath = findLog(logArg);
  if (!logPath) {
    console.log(`  ${C.RED}No log file found.${C.RESET}`);
    console.log(`  Checked: ${LOG_CANDIDATES.join(', ')}`);
    return;
  }
  
  console.log(`  Log: ${logPath}`);
  console.log(`  Period: last ${days} days | Threshold: ${threshold}σ`);
  console.log();
  
  const events = parseLog(logPath, days);
  console.log(`  Events found: ${events.length}`);
  console.log();
  
  const anomalies = detectAnomalies(events, threshold);
  
  // Sort by severity
  const severityOrder = { high: 0, medium: 1, low: 2, info: 3 };
  anomalies.sort((a, b) => (severityOrder[a.severity] || 3) - (severityOrder[b.severity] || 3));
  
  const high = anomalies.filter(a => a.severity === 'high');
  const medium = anomalies.filter(a => a.severity === 'medium');
  const info = anomalies.filter(a => a.severity === 'info');
  
  if (high.length > 0) {
    console.log(`  ${C.BG_RED}${C.WHITE} 🚨 HIGH SEVERITY (${high.length}) ${C.RESET}`);
    console.log();
    for (const a of high) {
      console.log(`  ${C.RED}[${a.type}]${C.RESET} ${a.message}`);
      if (a.timestamp) console.log(`    ${C.DIM}at ${a.timestamp}${C.RESET}`);
    }
    console.log();
  }
  
  if (medium.length > 0) {
    console.log(`  ${C.BG_YELLOW}${C.BLACK} ⚠ MEDIUM SEVERITY (${medium.length}) ${C.RESET}`);
    console.log();
    for (const a of medium) {
      console.log(`  ${C.YELLOW}[${a.type}]${C.RESET} ${a.message}`);
    }
    console.log();
  }
  
  if (info.length > 0) {
    for (const a of info) {
      console.log(`  ${C.CYAN}[info]${C.RESET} ${a.message}`);
    }
    console.log();
  }
  
  if (anomalies.length === 0) {
    console.log(`  ${C.GREEN}✅ No anomalies detected. Spending patterns look normal.${C.RESET}`);
    console.log();
  }
  
  // Summary stats
  console.log(`  ${C.BOLD}── Statistical Summary ──${C.RESET}`);
  const costs = events.filter(e => e.cost > 0).map(e => e.cost);
  if (costs.length > 0) {
    console.log(`    Mean cost/request: $${mean(costs).toFixed(3)}`);
    console.log(`    Std deviation:     $${stddev(costs).toFixed(3)}`);
    console.log(`    Min:               $${Math.min(...costs).toFixed(3)}`);
    console.log(`    Max:               $${Math.max(...costs).toFixed(3)}`);
    console.log(`    Total:             $${costs.reduce((s, v) => s + v, 0).toFixed(2)}`);
  }
  
  const hbCount = events.filter(e => e.isHeartbeat).length;
  const realCount = events.length - hbCount;
  console.log(`    Heartbeats:        ${hbCount} (${(hbCount / events.length * 100).toFixed(0)}%)`);
  console.log(`    Real requests:     ${realCount} (${(realCount / events.length * 100).toFixed(0)}%)`);
  
  // Save state
  const state = {
    lastRun: new Date().toISOString(),
    anomalyCount: { high: high.length, medium: medium.length, info: info.length },
    eventsAnalyzed: events.length,
    period: `${days} days`,
    threshold
  };
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  
  // Alert output for webhook
  if (args.includes('--alert') && high.length > 0) {
    const alertPath = '/tmp/anomaly-alert.json';
    fs.writeFileSync(alertPath, JSON.stringify({
      timestamp: new Date().toISOString(),
      severity: 'high',
      anomalies: high,
      summary: `${high.length} high-severity anomalies detected`
    }, null, 2));
    console.log();
    console.log(`  ${C.CYAN}Alert JSON: ${alertPath}${C.RESET}`);
  }
}

main();
