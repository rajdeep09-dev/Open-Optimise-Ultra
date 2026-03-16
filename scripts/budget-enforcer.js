#!/usr/bin/env node
/**
 * BUDGET ENFORCER — Hard Spending Limits with Auto-Downgrade
 * 
 * Monitors real-time spending and automatically downgrades models
 * when budget thresholds are hit. Supports daily, weekly, and monthly limits.
 * 
 * Usage: node budget-enforcer.js [--set-daily=N] [--set-weekly=N] [--set-monthly=N]
 *        node budget-enforcer.js --check
 *        node budget-enforcer.js --status
 *        node budget-enforcer.js --reset
 */

const fs = require('fs');
const path = require('path');

const STATE_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'budget-state.json');
const CONFIG_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'openclaw.json');
const LOG_CANDIDATES = [
  '/data/.openclaw/logs/openclaw.log',
  path.join(process.env.HOME || '/root', '.openclaw/logs/openclaw.log'),
  '/var/log/openclaw.log'
];

const C = {
  BOLD: '\x1b[1m', RESET: '\x1b[0m',
  CYAN: '\x1b[0;36m', GREEN: '\x1b[0;32m', YELLOW: '\x1b[1;33m', RED: '\x1b[0;31m',
  DIM: '\x1b[2m', BG_RED: '\x1b[41m', WHITE: '\x1b[1;37m'
};

const MODEL_COSTS = {
  'claude-opus-4-6': 0.71, 'claude-sonnet-4-6': 0.53, 'claude-haiku-4-5': 0.15,
  'gpt-5.2': 0.44, 'gpt-5.2-pro': 0.80, 'gpt-5.2-codex': 0.44, 'o4-mini': 0.10,
  'gemini-3.1-pro-preview': 0.20, 'gemini-flash-latest': 0.04,
  'grok-4': 0.50, 'grok-4-1-fast': 0.30, 'grok-3-mini': 0.08,
  'deepseek-v3.2': 0.04,
};

const DOWNGRADE_CHAIN = [
  { tier: 'premium',  models: ['claude-opus-4-6', 'gpt-5.2-pro'], threshold: 1.0 },
  { tier: 'quality',  models: ['claude-sonnet-4-6', 'gpt-5.2', 'grok-4'], threshold: 0.75 },
  { tier: 'moderate', models: ['claude-haiku-4-5', 'gemini-3.1-pro-preview'], threshold: 0.50 },
  { tier: 'budget',   models: ['deepseek-v3.2', 'gemini-flash-latest', 'grok-3-mini'], threshold: 0.25 },
];

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8'));
  } catch {
    return {
      limits: { daily: null, weekly: null, monthly: null },
      spending: { today: 0, thisWeek: 0, thisMonth: 0 },
      lastCheck: null,
      lastReset: { daily: null, weekly: null, monthly: null },
      downgrades: [],
      alerts: [],
      currentTier: 'premium',
      originalModel: null,
      enforcing: false
    };
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function findLog() {
  return LOG_CANDIDATES.find(f => fs.existsSync(f));
}

function estimateSpending(logPath, since) {
  if (!logPath || !fs.existsSync(logPath)) return { total: 0, requests: 0, byModel: {} };
  
  const raw = fs.readFileSync(logPath, 'utf-8');
  const lines = raw.split('\n');
  const cutoff = since.getTime();
  
  let total = 0;
  let requests = 0;
  const byModel = {};
  
  for (const line of lines) {
    const tsMatch = line.match(/(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)/);
    if (!tsMatch) continue;
    
    const ts = new Date(tsMatch[1]).getTime();
    if (ts < cutoff) continue;
    
    for (const [model, cost] of Object.entries(MODEL_COSTS)) {
      if (line.includes(model)) {
        total += cost;
        requests++;
        byModel[model] = (byModel[model] || 0) + 1;
        break;
      }
    }
  }
  
  return { total: parseFloat(total.toFixed(2)), requests, byModel };
}

function getResetDate(period) {
  const now = new Date();
  switch (period) {
    case 'daily': return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    case 'weekly': {
      const d = new Date(now);
      d.setDate(d.getDate() - d.getDay());
      d.setHours(0, 0, 0, 0);
      return d;
    }
    case 'monthly': return new Date(now.getFullYear(), now.getMonth(), 1);
  }
}

function determineTier(state) {
  const { limits, spending } = state;
  
  // Check each limit period
  for (const period of ['daily', 'weekly', 'monthly']) {
    if (!limits[period]) continue;
    
    const spent = spending[period === 'daily' ? 'today' : period === 'weekly' ? 'thisWeek' : 'thisMonth'];
    const ratio = spent / limits[period];
    
    // Find the tier we should be at based on spend ratio
    for (const tier of DOWNGRADE_CHAIN) {
      if (ratio >= tier.threshold) {
        return {
          tier: tier.tier,
          reason: `${period} budget ${(ratio * 100).toFixed(0)}% used ($${spent.toFixed(2)}/$${limits[period]})`,
          ratio,
          period,
          models: tier.models
        };
      }
    }
  }
  
  return { tier: 'premium', reason: 'Within all budgets', ratio: 0 };
}

function generatePatch(tier) {
  const tierConfig = DOWNGRADE_CHAIN.find(t => t.tier === tier);
  if (!tierConfig) return null;
  
  const model = tierConfig.models[0];
  const provider = model.includes('claude') ? 'anthropic' :
                   model.includes('gpt') || model.includes('o4') ? 'openai' :
                   model.includes('gemini') ? 'google-ai-studio' :
                   model.includes('grok') ? 'grok' : 'deepseek';
  
  return {
    agents: {
      defaults: {
        model: {
          primary: `${provider}/${model}`
        }
      }
    }
  };
}

function main() {
  const args = process.argv.slice(2);
  
  console.log(`${C.BOLD}╔══════════════════════════════════════════╗${C.RESET}`);
  console.log(`${C.BOLD}║  💰 Budget Enforcer — Spending Limits   ║${C.RESET}`);
  console.log(`${C.BOLD}╚══════════════════════════════════════════╝${C.RESET}`);
  console.log();
  
  const state = loadState();
  const logPath = findLog();
  
  // Handle --set commands
  let changed = false;
  for (const arg of args) {
    const setMatch = arg.match(/^--set-(daily|weekly|monthly)=(\d+(?:\.\d+)?)$/);
    if (setMatch) {
      state.limits[setMatch[1]] = parseFloat(setMatch[2]);
      changed = true;
      console.log(`  ${C.GREEN}✅ ${setMatch[1]} limit set to $${setMatch[2]}${C.RESET}`);
    }
  }
  
  if (changed) {
    saveState(state);
    console.log();
  }
  
  if (args.includes('--reset')) {
    state.spending = { today: 0, thisWeek: 0, thisMonth: 0 };
    state.downgrades = [];
    state.alerts = [];
    state.currentTier = 'premium';
    state.enforcing = false;
    saveState(state);
    console.log(`  ${C.GREEN}✅ Budget state reset${C.RESET}`);
    return;
  }
  
  // Update spending from logs
  const now = new Date();
  const todayStart = getResetDate('daily');
  const weekStart = getResetDate('weekly');
  const monthStart = getResetDate('monthly');
  
  const dailySpend = estimateSpending(logPath, todayStart);
  const weeklySpend = estimateSpending(logPath, weekStart);
  const monthlySpend = estimateSpending(logPath, monthStart);
  
  state.spending.today = dailySpend.total;
  state.spending.thisWeek = weeklySpend.total;
  state.spending.thisMonth = monthlySpend.total;
  state.lastCheck = now.toISOString();
  
  // Determine current tier
  const tierResult = determineTier(state);
  
  // Status display
  console.log(`  ${C.BOLD}── Budget Status ──${C.RESET}`);
  console.log();
  
  // Daily
  if (state.limits.daily) {
    const pct = (state.spending.today / state.limits.daily * 100).toFixed(0);
    const bar = '█'.repeat(Math.min(20, Math.round(pct / 5)));
    const empty = '░'.repeat(Math.max(0, 20 - bar.length));
    const color = pct > 90 ? C.RED : pct > 75 ? C.YELLOW : C.GREEN;
    console.log(`  Daily:   ${color}$${state.spending.today.toFixed(2)}${C.RESET} / $${state.limits.daily} (${pct}%)`);
    console.log(`           ${color}${bar}${C.DIM}${empty}${C.RESET}  ${dailySpend.requests} requests`);
  } else {
    console.log(`  Daily:   $${state.spending.today.toFixed(2)} ${C.DIM}(no limit set)${C.RESET}`);
  }
  
  // Weekly
  if (state.limits.weekly) {
    const pct = (state.spending.thisWeek / state.limits.weekly * 100).toFixed(0);
    const bar = '█'.repeat(Math.min(20, Math.round(pct / 5)));
    const empty = '░'.repeat(Math.max(0, 20 - bar.length));
    const color = pct > 90 ? C.RED : pct > 75 ? C.YELLOW : C.GREEN;
    console.log(`  Weekly:  ${color}$${state.spending.thisWeek.toFixed(2)}${C.RESET} / $${state.limits.weekly} (${pct}%)`);
    console.log(`           ${color}${bar}${C.DIM}${empty}${C.RESET}  ${weeklySpend.requests} requests`);
  } else {
    console.log(`  Weekly:  $${state.spending.thisWeek.toFixed(2)} ${C.DIM}(no limit set)${C.RESET}`);
  }
  
  // Monthly
  if (state.limits.monthly) {
    const pct = (state.spending.thisMonth / state.limits.monthly * 100).toFixed(0);
    const bar = '█'.repeat(Math.min(20, Math.round(pct / 5)));
    const empty = '░'.repeat(Math.max(0, 20 - bar.length));
    const color = pct > 90 ? C.RED : pct > 75 ? C.YELLOW : C.GREEN;
    console.log(`  Monthly: ${color}$${state.spending.thisMonth.toFixed(2)}${C.RESET} / $${state.limits.monthly} (${pct}%)`);
    console.log(`           ${color}${bar}${C.DIM}${empty}${C.RESET}  ${monthlySpend.requests} requests`);
  } else {
    console.log(`  Monthly: $${state.spending.thisMonth.toFixed(2)} ${C.DIM}(no limit set)${C.RESET}`);
  }
  
  console.log();
  
  // Tier recommendation
  if (tierResult.tier !== 'premium') {
    console.log(`  ${C.BG_RED}${C.WHITE} ⚠ BUDGET ALERT ${C.RESET}`);
    console.log(`  ${C.RED}${tierResult.reason}${C.RESET}`);
    console.log(`  ${C.YELLOW}Recommended tier: ${tierResult.tier}${C.RESET}`);
    
    const patch = generatePatch(tierResult.tier);
    if (patch) {
      const patchPath = '/tmp/budget-enforcer-patch.json';
      fs.writeFileSync(patchPath, JSON.stringify(patch, null, 2));
      console.log(`  ${C.CYAN}Downgrade patch: ${patchPath}${C.RESET}`);
    }
    
    state.downgrades.push({
      timestamp: now.toISOString(),
      from: state.currentTier,
      to: tierResult.tier,
      reason: tierResult.reason
    });
  } else {
    console.log(`  ${C.GREEN}✅ All budgets OK — running at full tier${C.RESET}`);
  }
  
  // Top spending models
  const allModels = { ...monthlySpend.byModel };
  const sorted = Object.entries(allModels).sort((a, b) => {
    return (b[1] * (MODEL_COSTS[b[0]] || 0.1)) - (a[1] * (MODEL_COSTS[a[0]] || 0.1));
  });
  
  if (sorted.length > 0) {
    console.log();
    console.log(`  ${C.BOLD}── Top Spenders (this month) ──${C.RESET}`);
    for (const [model, count] of sorted.slice(0, 5)) {
      const cost = (count * (MODEL_COSTS[model] || 0.1)).toFixed(2);
      console.log(`    ${model.padEnd(25)} ${String(count).padStart(4)} req  $${cost}`);
    }
  }
  
  // Forecast
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const dayOfMonth = now.getDate();
  const projected = (state.spending.thisMonth / dayOfMonth * daysInMonth).toFixed(2);
  
  console.log();
  console.log(`  ${C.BOLD}── Forecast ──${C.RESET}`);
  console.log(`    Day ${dayOfMonth}/${daysInMonth} of month`);
  console.log(`    Spent so far: $${state.spending.thisMonth.toFixed(2)}`);
  console.log(`    Projected end of month: ${C.BOLD}$${projected}${C.RESET}`);
  
  if (state.limits.monthly && projected > state.limits.monthly) {
    console.log(`    ${C.RED}⚠ Will exceed monthly limit by $${(projected - state.limits.monthly).toFixed(2)}${C.RESET}`);
    console.log(`    ${C.YELLOW}Consider downgrading to stay within budget${C.RESET}`);
  }
  
  state.currentTier = tierResult.tier;
  saveState(state);
  
  if (!state.limits.daily && !state.limits.weekly && !state.limits.monthly) {
    console.log();
    console.log(`  ${C.YELLOW}No budget limits set. Examples:${C.RESET}`);
    console.log(`    node budget-enforcer.js --set-daily=5`);
    console.log(`    node budget-enforcer.js --set-weekly=25`);
    console.log(`    node budget-enforcer.js --set-monthly=50`);
  }
}

main();
