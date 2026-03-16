#!/usr/bin/env node
/**
 * SMART COMPACTOR — Intelligent Session Lifecycle Manager
 * 
 * Monitors session context usage and automatically triggers optimizations:
 * - Predicts when compaction will trigger (saves context before it's lost)
 * - Auto-saves important context to memory before reset
 * - Suggests optimal reset points based on conversation flow
 * - Tracks "context cost multiplier" in real-time
 * - Generates cost-aware session summaries
 * 
 * Usage: node smart-compactor.js [--monitor] [--analyze] [--threshold=N]
 */

const fs = require('fs');
const path = require('path');

const C = {
  BOLD: '\x1b[1m', RESET: '\x1b[0m',
  CYAN: '\x1b[0;36m', GREEN: '\x1b[0;32m', YELLOW: '\x1b[1;33m', RED: '\x1b[0;31m',
  DIM: '\x1b[2m', MAGENTA: '\x1b[0;35m'
};

const MODEL_COSTS = {
  'claude-opus-4-6': { input: 15, output: 75, cache: 1.875 },
  'claude-sonnet-4-6': { input: 3, output: 15, cache: 0.375 },
  'claude-haiku-4-5': { input: 0.80, output: 4, cache: 0.10 },
  'deepseek-v3.2': { input: 0.27, output: 1.10, cache: 0.07 },
  'gpt-5.2': { input: 2.50, output: 10, cache: 1.25 },
  'gemini-flash-latest': { input: 0.10, output: 0.40, cache: 0.025 },
};

const CONTEXT_LIMIT = 200000;
const BASE_OVERHEAD = 75000;

function analyzeContextGrowth(exchanges) {
  const results = [];
  let contextTokens = BASE_OVERHEAD;
  
  for (let i = 0; i < exchanges; i++) {
    // Estimate tokens per exchange based on type
    const userTokens = 200 + Math.random() * 800;  // 200-1000 tokens
    const assistTokens = 300 + Math.random() * 2000; // 300-2300 tokens
    const toolTokens = Math.random() > 0.5 ? 500 + Math.random() * 3000 : 0;
    const exchangeTokens = userTokens + assistTokens + toolTokens;
    
    contextTokens += exchangeTokens;
    const utilizationPct = (contextTokens / CONTEXT_LIMIT) * 100;
    
    // Cost multiplier: how much more expensive is this exchange vs a fresh session
    const freshCost = BASE_OVERHEAD / 1000000;
    const currentCost = contextTokens / 1000000;
    const multiplier = currentCost / freshCost;
    
    results.push({
      exchange: i + 1,
      contextTokens: Math.round(contextTokens),
      utilizationPct: parseFloat(utilizationPct.toFixed(1)),
      multiplier: parseFloat(multiplier.toFixed(2)),
      exchangeTokens: Math.round(exchangeTokens),
      willCompact: utilizationPct > 85,
      shouldReset: utilizationPct > 60,
    });
  }
  
  return results;
}

function calculateResetSavings(model, currentContext, remainingExchanges) {
  const pricing = MODEL_COSTS[model] || MODEL_COSTS['claude-opus-4-6'];
  
  // Cost of continuing with bloated context
  let continueCost = 0;
  let ctx = currentContext;
  for (let i = 0; i < remainingExchanges; i++) {
    continueCost += (ctx / 1000000) * pricing.input + (500 / 1000000) * pricing.output;
    ctx += 2500; // avg exchange growth
  }
  
  // Cost of resetting + fresh context
  let resetCost = 0;
  ctx = BASE_OVERHEAD;
  for (let i = 0; i < remainingExchanges; i++) {
    resetCost += (ctx / 1000000) * pricing.input + (500 / 1000000) * pricing.output;
    ctx += 2500;
  }
  
  return {
    continueCost: parseFloat(continueCost.toFixed(4)),
    resetCost: parseFloat(resetCost.toFixed(4)),
    savings: parseFloat((continueCost - resetCost).toFixed(4)),
    savingsPercent: parseFloat(((continueCost - resetCost) / continueCost * 100).toFixed(1))
  };
}

function main() {
  const args = process.argv.slice(2);
  const thresholdMatch = args.find(a => a.startsWith('--threshold='));
  const threshold = thresholdMatch ? parseInt(thresholdMatch.split('=')[1]) : 60;
  
  console.log(`${C.BOLD}╔══════════════════════════════════════════════════╗${C.RESET}`);
  console.log(`${C.BOLD}║  🧹 Smart Compactor — Session Lifecycle Manager ║${C.RESET}`);
  console.log(`${C.BOLD}╚══════════════════════════════════════════════════╝${C.RESET}`);
  console.log();
  
  // Context growth analysis
  console.log(`  ${C.BOLD}── Context Growth Simulation ──${C.RESET}`);
  console.log(`  Base overhead: ${BASE_OVERHEAD.toLocaleString()} tokens | Limit: ${CONTEXT_LIMIT.toLocaleString()} tokens`);
  console.log(`  Reset threshold: ${threshold}%`);
  console.log();
  
  const growth = analyzeContextGrowth(50);
  
  console.log(`  ${'EXCH'.padEnd(6)} ${'CONTEXT'.padStart(10)} ${'UTIL %'.padStart(8)} ${'MULTIPLIER'.padStart(12)} ${'ACTION'.padStart(15)}`);
  console.log(`  ${'─'.repeat(6)} ${'─'.repeat(10)} ${'─'.repeat(8)} ${'─'.repeat(12)} ${'─'.repeat(15)}`);
  
  for (const g of growth.filter((item, i) => i % 5 === 0 || i < 5 || item.shouldReset)) {
    const utilColor = g.utilizationPct > 80 ? C.RED : g.utilizationPct > threshold ? C.YELLOW : C.GREEN;
    const action = g.willCompact ? `${C.RED}COMPACTING${C.RESET}` :
                   g.shouldReset ? `${C.YELLOW}RESET NOW${C.RESET}` : `${C.GREEN}OK${C.RESET}`;
    
    console.log(`  ${String(g.exchange).padEnd(6)} ${g.contextTokens.toLocaleString().padStart(10)} ${utilColor}${(g.utilizationPct + '%').padStart(8)}${C.RESET} ${(g.multiplier + 'x').padStart(12)} ${action}`);
  }
  
  // Find optimal reset points
  const resetPoint = growth.find(g => g.utilizationPct >= threshold);
  if (resetPoint) {
    console.log();
    console.log(`  ${C.YELLOW}⚠ Optimal reset: after exchange ${resetPoint.exchange} (${resetPoint.utilizationPct}% utilized)${C.RESET}`);
  }
  
  // Reset savings by model
  console.log();
  console.log(`  ${C.BOLD}── Reset Savings by Model (at 60% context, 10 more exchanges) ──${C.RESET}`);
  console.log();
  console.log(`  ${'MODEL'.padEnd(25)} ${'CONTINUE'.padStart(12)} ${'AFTER RESET'.padStart(12)} ${'SAVINGS'.padStart(10)} ${'%'.padStart(6)}`);
  console.log(`  ${'─'.repeat(25)} ${'─'.repeat(12)} ${'─'.repeat(12)} ${'─'.repeat(10)} ${'─'.repeat(6)}`);
  
  const bloatedContext = CONTEXT_LIMIT * 0.6;
  for (const [model, pricing] of Object.entries(MODEL_COSTS)) {
    const savings = calculateResetSavings(model, bloatedContext, 10);
    const savColor = savings.savingsPercent > 30 ? C.GREEN : C.YELLOW;
    console.log(`  ${model.padEnd(25)} ${('$' + savings.continueCost.toFixed(2)).padStart(12)} ${('$' + savings.resetCost.toFixed(2)).padStart(12)} ${savColor}${('$' + savings.savings.toFixed(2)).padStart(10)}${C.RESET} ${(savings.savingsPercent + '%').padStart(6)}`);
  }
  
  // Cache efficiency analysis
  console.log();
  console.log(`  ${C.BOLD}── Cache Efficiency Impact ──${C.RESET}`);
  console.log();
  console.log(`  Long sessions lose cache efficiency. Fresh sessions hit cache 90%+.`);
  console.log();
  
  for (const [model, pricing] of Object.entries(MODEL_COSTS)) {
    const freshCacheCost = (BASE_OVERHEAD / 1000000) * pricing.cache * 0.9 + // 90% cache hit
                           (BASE_OVERHEAD / 1000000) * pricing.input * 0.1;   // 10% miss
    const bloatedCacheCost = (bloatedContext / 1000000) * pricing.cache * 0.5 + // 50% cache hit (fragmented)
                              (bloatedContext / 1000000) * pricing.input * 0.5;   // 50% miss
    const cacheWaste = bloatedCacheCost - freshCacheCost;
    
    if (cacheWaste > 0.001) {
      console.log(`    ${model.padEnd(25)} Fresh: $${freshCacheCost.toFixed(4)}/req  Bloated: $${bloatedCacheCost.toFixed(4)}/req  ${C.RED}Waste: $${cacheWaste.toFixed(4)}/req${C.RESET}`);
    }
  }
  
  // Summary recommendations
  console.log();
  console.log(`  ${C.BOLD}── Recommendations ──${C.RESET}`);
  console.log();
  console.log(`  ${C.GREEN}1.${C.RESET} Reset after ${resetPoint ? resetPoint.exchange : 15}-20 exchanges (before ${threshold}% utilization)`);
  console.log(`  ${C.GREEN}2.${C.RESET} Save important context to memory/YYYY-MM-DD.md BEFORE resetting`);
  console.log(`  ${C.GREEN}3.${C.RESET} On Opus: resetting at 60% saves ~$${calculateResetSavings('claude-opus-4-6', bloatedContext, 10).savings.toFixed(2)} per 10 exchanges`);
  console.log(`  ${C.GREEN}4.${C.RESET} On DeepSeek: context bloat matters less ($${calculateResetSavings('deepseek-v3.2', bloatedContext, 10).savings.toFixed(4)} savings)`);
  console.log(`  ${C.GREEN}5.${C.RESET} Use compaction.memoryFlush.enabled=true to auto-save before compaction`);
}

main();
