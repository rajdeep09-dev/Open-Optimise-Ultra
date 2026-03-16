#!/usr/bin/env node
/**
 * SESSION OPTIMIZER — Automatic Session Management & Cost Containment
 * 
 * Monitors active sessions and recommends/executes:
 * - Session reset when context grows past cost threshold
 * - Model downgrade mid-session when budget nears limit
 * - Session kill for runaway subagents
 * - Cost cap per session
 * 
 * Usage: node session-optimizer.js [--monitor] [--max-cost=N] [--max-exchanges=N] [--auto]
 */

const fs = require('fs');
const path = require('path');

const C = {
  BOLD: '\x1b[1m', RESET: '\x1b[0m',
  CYAN: '\x1b[0;36m', GREEN: '\x1b[0;32m', YELLOW: '\x1b[1;33m', RED: '\x1b[0;31m',
  DIM: '\x1b[2m'
};

const STATE_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'session-optimizer-state.json');

const MODEL_COSTS = {
  'claude-opus-4-6': 0.71, 'claude-sonnet-4-6': 0.53, 'claude-haiku-4-5': 0.15,
  'gpt-5.2': 0.44, 'o4-mini': 0.10,
  'gemini-3.1-pro-preview': 0.20, 'gemini-flash-latest': 0.04,
  'grok-4': 0.50, 'grok-4-1-fast': 0.30,
  'deepseek-v3.2': 0.04,
};

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8')); }
  catch { return { sessions: {}, totalSaved: 0, resets: 0, downgrades: 0 }; }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function estimateSessionCost(model, exchanges, contextTokens) {
  const baseCost = MODEL_COSTS[model] || 0.10;
  // Cost grows with context — later exchanges cost more
  let total = 0;
  const baseOverhead = 75000; // system prompt tokens
  const tokensPerExchange = 2000;
  
  for (let i = 0; i < exchanges; i++) {
    const contextAtExchange = baseOverhead + (i * tokensPerExchange);
    const inputCostM = baseCost * 0.6; // ~60% of cost is input
    const outputCostM = baseCost * 0.4;
    const exchangeCost = (contextAtExchange / 1000000) * inputCostM * 15 + // rough $/M scaling
                          (500 / 1000000) * outputCostM * 75; // avg 500 output tokens
    total += exchangeCost;
  }
  
  return { total: parseFloat(total.toFixed(4)), avgPerExchange: parseFloat((total / Math.max(1, exchanges)).toFixed(4)) };
}

function analyzeSession(session) {
  const recommendations = [];
  
  // High exchange count
  if (session.exchanges > 20) {
    recommendations.push({
      type: 'reset',
      priority: 'high',
      message: `${session.exchanges} exchanges — context is bloated. Reset and continue.`,
      savings: `~$${(session.estimatedCost * 0.3).toFixed(2)} per future exchange`
    });
  } else if (session.exchanges > 10) {
    recommendations.push({
      type: 'consider-reset',
      priority: 'medium',
      message: `${session.exchanges} exchanges — getting expensive. Consider resetting.`,
      savings: `~$${(session.estimatedCost * 0.15).toFixed(2)} per future exchange`
    });
  }
  
  // Expensive model for simple session
  if (session.model && MODEL_COSTS[session.model] > 0.40 && session.avgToolCalls < 1) {
    recommendations.push({
      type: 'downgrade',
      priority: 'medium',
      message: `Using ${session.model} ($${MODEL_COSTS[session.model]}/req) for a simple chat session. Switch to budget.`,
      savings: `~$${((MODEL_COSTS[session.model] - 0.04) * session.exchanges).toFixed(2)} so far`
    });
  }
  
  // Cost cap exceeded
  if (session.maxCost && session.estimatedCost > session.maxCost) {
    recommendations.push({
      type: 'cap-exceeded',
      priority: 'critical',
      message: `Session cost $${session.estimatedCost.toFixed(2)} exceeds cap of $${session.maxCost}. Kill or downgrade.`,
    });
  }
  
  return recommendations;
}

function main() {
  const args = process.argv.slice(2);
  const maxCostArg = args.find(a => a.startsWith('--max-cost='));
  const maxExchangesArg = args.find(a => a.startsWith('--max-exchanges='));
  const maxCost = maxCostArg ? parseFloat(maxCostArg.split('=')[1]) : 5.0;
  const maxExchanges = maxExchangesArg ? parseInt(maxExchangesArg.split('=')[1]) : 25;
  
  console.log(`${C.BOLD}╔══════════════════════════════════════════╗${C.RESET}`);
  console.log(`${C.BOLD}║  🎯 Session Optimizer — Cost Containment║${C.RESET}`);
  console.log(`${C.BOLD}╚══════════════════════════════════════════╝${C.RESET}`);
  console.log();
  
  console.log(`  Limits: max $${maxCost}/session, max ${maxExchanges} exchanges`);
  console.log();
  
  // Simulate session scenarios (in production, reads from OpenClaw session API)
  const scenarios = [
    { name: 'Light chat (5 exchanges, DeepSeek)', model: 'deepseek-v3.2', exchanges: 5, avgToolCalls: 0 },
    { name: 'Normal work (15 exchanges, Opus)', model: 'claude-opus-4-6', exchanges: 15, avgToolCalls: 2 },
    { name: 'Heavy coding (30 exchanges, Opus)', model: 'claude-opus-4-6', exchanges: 30, avgToolCalls: 4 },
    { name: 'Simple Q&A on Opus (3 exchanges)', model: 'claude-opus-4-6', exchanges: 3, avgToolCalls: 0 },
    { name: 'Research session (20 exchanges, Sonnet)', model: 'claude-sonnet-4-6', exchanges: 20, avgToolCalls: 3 },
  ];
  
  console.log(`  ${C.BOLD}── Session Cost Analysis ──${C.RESET}`);
  console.log();
  console.log(`  ${'SESSION'.padEnd(45)} ${'EXCHANGES'.padStart(10)} ${'EST COST'.padStart(10)} ${'$/EXCHANGE'.padStart(12)} STATUS`);
  console.log(`  ${'─'.repeat(45)} ${'─'.repeat(10)} ${'─'.repeat(10)} ${'─'.repeat(12)} ${'─'.repeat(15)}`);
  
  for (const scenario of scenarios) {
    const cost = estimateSessionCost(scenario.model, scenario.exchanges);
    scenario.estimatedCost = cost.total;
    scenario.maxCost = maxCost;
    
    const status = cost.total > maxCost ? `${C.RED}OVER CAP${C.RESET}` :
                   scenario.exchanges > maxExchanges ? `${C.YELLOW}TOO LONG${C.RESET}` :
                   `${C.GREEN}OK${C.RESET}`;
    
    console.log(`  ${scenario.name.padEnd(45)} ${String(scenario.exchanges).padStart(10)} ${('$' + cost.total.toFixed(2)).padStart(10)} ${('$' + cost.avgPerExchange.toFixed(4)).padStart(12)} ${status}`);
  }
  
  console.log();
  console.log(`  ${C.BOLD}── Recommendations ──${C.RESET}`);
  console.log();
  
  let totalPotentialSavings = 0;
  
  for (const scenario of scenarios) {
    const recs = analyzeSession(scenario);
    if (recs.length > 0) {
      console.log(`  ${C.CYAN}${scenario.name}:${C.RESET}`);
      for (const rec of recs) {
        const icon = rec.priority === 'critical' ? '🔴' : rec.priority === 'high' ? '🟡' : '🟢';
        console.log(`    ${icon} ${rec.message}`);
        if (rec.savings) {
          console.log(`       Potential savings: ${C.GREEN}${rec.savings}${C.RESET}`);
        }
      }
      console.log();
    }
  }
  
  // Cost comparison table
  console.log(`  ${C.BOLD}── Model Impact on Session Cost ──${C.RESET}`);
  console.log();
  console.log(`  ${'MODEL'.padEnd(25)} ${'5 EXCH'.padStart(10)} ${'10 EXCH'.padStart(10)} ${'20 EXCH'.padStart(10)} ${'50 EXCH'.padStart(10)}`);
  console.log(`  ${'─'.repeat(25)} ${'─'.repeat(10)} ${'─'.repeat(10)} ${'─'.repeat(10)} ${'─'.repeat(10)}`);
  
  for (const [model, cost] of Object.entries(MODEL_COSTS).sort((a, b) => a[1] - b[1])) {
    const c5 = estimateSessionCost(model, 5).total;
    const c10 = estimateSessionCost(model, 10).total;
    const c20 = estimateSessionCost(model, 20).total;
    const c50 = estimateSessionCost(model, 50).total;
    
    const name = model.length > 23 ? model.substring(0, 23) + '..' : model;
    console.log(`  ${name.padEnd(25)} ${('$' + c5.toFixed(2)).padStart(10)} ${('$' + c10.toFixed(2)).padStart(10)} ${('$' + c20.toFixed(2)).padStart(10)} ${('$' + c50.toFixed(2)).padStart(10)}`);
  }
  
  console.log();
  console.log(`  ${C.BOLD}Key insight:${C.RESET} Exchange #50 costs ${C.RED}2-3x more${C.RESET} than exchange #1`);
  console.log(`  because context has grown. Reset early to keep per-exchange cost flat.`);
}

main();
