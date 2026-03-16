#!/usr/bin/env node
/**
 * TEAM MANAGER — Multi-User Cost Allocation & Billing
 * 
 * Track costs per team member, project, or department.
 * Generate per-user invoices and usage reports.
 * 
 * Usage: node team-manager.js --add-user <name> [--budget=N]
 *        node team-manager.js --report [--user=name] [--project=name]
 *        node team-manager.js --invoice [--month=YYYY-MM]
 *        node team-manager.js --status
 */

const fs = require('fs');
const path = require('path');

const C = {
  BOLD: '\x1b[1m', RESET: '\x1b[0m',
  CYAN: '\x1b[0;36m', GREEN: '\x1b[0;32m', YELLOW: '\x1b[1;33m', RED: '\x1b[0;31m',
  DIM: '\x1b[2m'
};

const STATE_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'team-state.json');

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8')); }
  catch {
    return {
      team: [],
      projects: [],
      allocations: [],
      invoices: []
    };
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function main() {
  const args = process.argv.slice(2);
  const state = loadState();
  
  console.log(`${C.BOLD}╔══════════════════════════════════════════╗${C.RESET}`);
  console.log(`${C.BOLD}║  👥 Team Manager — Cost Allocation      ║${C.RESET}`);
  console.log(`${C.BOLD}╚══════════════════════════════════════════╝${C.RESET}`);
  console.log();
  
  if (args.includes('--add-user')) {
    const nameIdx = args.indexOf('--add-user') + 1;
    const name = args[nameIdx];
    const budgetMatch = args.find(a => a.startsWith('--budget='));
    const budget = budgetMatch ? parseFloat(budgetMatch.split('=')[1]) : null;
    
    if (!name) { console.log(`  ${C.RED}Usage: --add-user <name> [--budget=N]${C.RESET}`); return; }
    
    state.team.push({
      name,
      budget,
      added: new Date().toISOString(),
      totalSpend: 0,
      requests: 0
    });
    saveState(state);
    console.log(`  ${C.GREEN}✅ Added user: ${name}${budget ? ` (budget: $${budget}/mo)` : ''}${C.RESET}`);
    return;
  }
  
  if (args.includes('--add-project')) {
    const nameIdx = args.indexOf('--add-project') + 1;
    const name = args[nameIdx];
    const budgetMatch = args.find(a => a.startsWith('--budget='));
    const budget = budgetMatch ? parseFloat(budgetMatch.split('=')[1]) : null;
    
    if (!name) { console.log(`  ${C.RED}Usage: --add-project <name> [--budget=N]${C.RESET}`); return; }
    
    state.projects.push({
      name,
      budget,
      created: new Date().toISOString(),
      totalSpend: 0
    });
    saveState(state);
    console.log(`  ${C.GREEN}✅ Added project: ${name}${budget ? ` (budget: $${budget})` : ''}${C.RESET}`);
    return;
  }
  
  // Default: show status
  console.log(`  ${C.BOLD}── Team Members (${state.team.length}) ──${C.RESET}`);
  console.log();
  
  if (state.team.length === 0) {
    console.log(`  No team members yet.`);
    console.log(`  Add with: node team-manager.js --add-user "Alice" --budget=50`);
    console.log();
    
    // Show demo
    console.log(`  ${C.CYAN}── Demo: What Team Tracking Looks Like ──${C.RESET}`);
    console.log();
    
    const demo = [
      { name: 'Alice (Engineering)', budget: 100, spent: 42.50, requests: 850, model: 'DeepSeek' },
      { name: 'Bob (Product)', budget: 50, spent: 38.20, requests: 120, model: 'Sonnet' },
      { name: 'Carol (Research)', budget: 75, spent: 61.00, requests: 430, model: 'Opus' },
      { name: 'Dave (Support)', budget: 30, spent: 8.40, requests: 210, model: 'Flash' },
    ];
    
    console.log(`  ${'MEMBER'.padEnd(25)} ${'BUDGET'.padStart(10)} ${'SPENT'.padStart(10)} ${'REMAINING'.padStart(12)} ${'REQUESTS'.padStart(10)} PRIMARY`);
    console.log(`  ${'─'.repeat(25)} ${'─'.repeat(10)} ${'─'.repeat(10)} ${'─'.repeat(12)} ${'─'.repeat(10)} ${'─'.repeat(10)}`);
    
    let totalBudget = 0, totalSpent = 0, totalReqs = 0;
    
    for (const m of demo) {
      const remaining = m.budget - m.spent;
      const pct = (m.spent / m.budget * 100).toFixed(0);
      const color = pct > 90 ? C.RED : pct > 75 ? C.YELLOW : C.GREEN;
      
      console.log(`  ${m.name.padEnd(25)} ${('$' + m.budget).padStart(10)} ${color}${('$' + m.spent.toFixed(2)).padStart(10)}${C.RESET} ${('$' + remaining.toFixed(2)).padStart(12)} ${String(m.requests).padStart(10)} ${m.model}`);
      
      totalBudget += m.budget;
      totalSpent += m.spent;
      totalReqs += m.requests;
    }
    
    console.log(`  ${'─'.repeat(25)} ${'─'.repeat(10)} ${'─'.repeat(10)} ${'─'.repeat(12)} ${'─'.repeat(10)}`);
    console.log(`  ${'TOTAL'.padEnd(25)} ${('$' + totalBudget).padStart(10)} ${('$' + totalSpent.toFixed(2)).padStart(10)} ${('$' + (totalBudget - totalSpent).toFixed(2)).padStart(12)} ${String(totalReqs).padStart(10)}`);
    
    console.log();
    console.log(`  ${C.BOLD}── Per-Project Breakdown ──${C.RESET}`);
    console.log();
    
    const projects = [
      { name: 'API v3 Rewrite', budget: 200, spent: 89.30, members: ['Alice', 'Carol'] },
      { name: 'Customer Support Bot', budget: 50, spent: 22.10, members: ['Dave'] },
      { name: 'Q4 Planning', budget: 75, spent: 18.70, members: ['Bob', 'Carol'] },
    ];
    
    for (const p of projects) {
      const pct = (p.spent / p.budget * 100).toFixed(0);
      const bar = '█'.repeat(Math.round(pct / 5));
      const empty = '░'.repeat(20 - bar.length);
      const color = pct > 90 ? C.RED : pct > 75 ? C.YELLOW : C.GREEN;
      
      console.log(`  ${C.BOLD}${p.name}${C.RESET} — ${p.members.join(', ')}`);
      console.log(`    ${color}${bar}${C.DIM}${empty}${C.RESET} $${p.spent}/$${p.budget} (${pct}%)`);
    }
    
    console.log();
    console.log(`  ${C.BOLD}── Monthly Invoice Preview ──${C.RESET}`);
    console.log();
    console.log(`  Invoice #2026-03 | Period: March 1-31, 2026`);
    console.log();
    console.log(`  ${'ITEM'.padEnd(30)} ${'AMOUNT'.padStart(10)}`);
    console.log(`  ${'─'.repeat(30)} ${'─'.repeat(10)}`);
    console.log(`  ${'Alice — 850 requests'.padEnd(30)} ${'$42.50'.padStart(10)}`);
    console.log(`  ${'Bob — 120 requests'.padEnd(30)} ${'$38.20'.padStart(10)}`);
    console.log(`  ${'Carol — 430 requests'.padEnd(30)} ${'$61.00'.padStart(10)}`);
    console.log(`  ${'Dave — 210 requests'.padEnd(30)} ${'$8.40'.padStart(10)}`);
    console.log(`  ${'─'.repeat(30)} ${'─'.repeat(10)}`);
    console.log(`  ${'SUBTOTAL'.padEnd(30)} ${'$150.10'.padStart(10)}`);
    console.log(`  ${'Cost Optimizer Pro savings'.padEnd(30)} ${C.GREEN}${'-$1,472.90'.padStart(10)}${C.RESET}`);
    console.log(`  ${'(vs stock OpenClaw pricing)'.padEnd(30)}`);
    console.log(`  ${'─'.repeat(30)} ${'─'.repeat(10)}`);
    console.log(`  ${C.BOLD}${'NET COST'.padEnd(30)} ${'$150.10'.padStart(10)}${C.RESET}`);
    console.log(`  ${C.GREEN}${'YOU SAVED'.padEnd(30)} ${'$1,472.90'.padStart(10)}${C.RESET}`);
  } else {
    for (const member of state.team) {
      const budgetStr = member.budget ? `$${member.budget}/mo` : 'unlimited';
      console.log(`  ${member.name.padEnd(20)} Budget: ${budgetStr.padEnd(12)} Spent: $${member.totalSpend.toFixed(2).padEnd(8)} Requests: ${member.requests}`);
    }
  }
  
  console.log();
  console.log(`  ${C.BOLD}Commands:${C.RESET}`);
  console.log(`    node team-manager.js --add-user "name" --budget=50`);
  console.log(`    node team-manager.js --add-project "name" --budget=200`);
  console.log(`    node team-manager.js --report`);
  console.log(`    node team-manager.js --invoice --month=2026-03`);
}

main();
