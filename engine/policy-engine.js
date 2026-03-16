#!/usr/bin/env node
/**
 * POLICY ENGINE — Rule-Based Cost Governance
 * 
 * Define and enforce cost policies across your OpenClaw deployment:
 * - Time-based policies (night mode, weekend mode)
 * - User-based policies (per-team-member limits)
 * - Task-based policies (coding = quality, chat = budget)
 * - Emergency policies (kill switch, force-free mode)
 * - Compliance policies (max spend per session, audit trail)
 * 
 * Usage: node policy-engine.js [--add <policy.json>] [--list] [--check] [--enforce]
 */

const fs = require('fs');
const path = require('path');

const C = {
  BOLD: '\x1b[1m', RESET: '\x1b[0m',
  CYAN: '\x1b[0;36m', GREEN: '\x1b[0;32m', YELLOW: '\x1b[1;33m', RED: '\x1b[0;31m',
  DIM: '\x1b[2m'
};

const POLICY_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'cost-policies.json');
const AUDIT_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'policy-audit.log');

const DEFAULT_POLICIES = [
  {
    id: 'night-mode',
    name: 'Night Mode Cost Reduction',
    description: 'Downgrade to budget models between 11PM-7AM UTC',
    enabled: true,
    type: 'time',
    conditions: { hours: { start: 23, end: 7 } },
    action: { type: 'force-tier', tier: 'budget' },
    priority: 10
  },
  {
    id: 'weekend-saver',
    name: 'Weekend Cost Saver',
    description: 'Use budget models on weekends (lower urgency)',
    enabled: true,
    type: 'time',
    conditions: { days: [0, 6] },
    action: { type: 'force-tier', tier: 'budget' },
    priority: 5
  },
  {
    id: 'heartbeat-free',
    name: 'Free Heartbeats',
    description: 'Always use cheapest model for heartbeats',
    enabled: true,
    type: 'task',
    conditions: { isHeartbeat: true },
    action: { type: 'force-tier', tier: 'free' },
    priority: 100
  },
  {
    id: 'session-cap',
    name: 'Session Cost Cap',
    description: 'Downgrade model when session exceeds $5',
    enabled: true,
    type: 'session',
    conditions: { maxSessionCost: 5.0 },
    action: { type: 'downgrade-one-tier' },
    priority: 50
  },
  {
    id: 'daily-cap',
    name: 'Daily Spend Cap',
    description: 'Switch to free models when daily spend exceeds $10',
    enabled: true,
    type: 'budget',
    conditions: { maxDailySpend: 10.0 },
    action: { type: 'force-tier', tier: 'free' },
    priority: 90
  },
  {
    id: 'monthly-warning',
    name: 'Monthly Budget Warning',
    description: 'Alert when monthly spend exceeds 80% of budget',
    enabled: true,
    type: 'budget',
    conditions: { monthlyBudget: 100, warningAt: 0.80 },
    action: { type: 'alert', message: 'Monthly budget 80% depleted' },
    priority: 70
  },
  {
    id: 'code-quality',
    name: 'Code Tasks Use Quality Models',
    description: 'Coding tasks always get at least quality-tier model',
    enabled: true,
    type: 'task',
    conditions: { keywords: ['code', 'implement', 'debug', 'refactor', 'build'] },
    action: { type: 'min-tier', tier: 'quality' },
    priority: 30
  },
  {
    id: 'emergency-killswitch',
    name: 'Emergency Kill Switch',
    description: 'Force all requests to free. Enable manually in emergencies.',
    enabled: false,
    type: 'emergency',
    conditions: {},
    action: { type: 'force-tier', tier: 'free' },
    priority: 1000
  },
  {
    id: 'long-session-warning',
    name: 'Long Session Warning',
    description: 'Alert after 15 exchanges in a session',
    enabled: true,
    type: 'session',
    conditions: { maxExchanges: 15 },
    action: { type: 'alert', message: 'Session has 15+ exchanges. Consider resetting to save costs.' },
    priority: 20
  },
  {
    id: 'subagent-budget',
    name: 'Subagent Cost Control',
    description: 'Subagents always use budget models',
    enabled: true,
    type: 'task',
    conditions: { isSubagent: true },
    action: { type: 'force-tier', tier: 'budget' },
    priority: 40
  },
];

function loadPolicies() {
  try { return JSON.parse(fs.readFileSync(POLICY_PATH, 'utf-8')); }
  catch { return DEFAULT_POLICIES; }
}

function savePolicies(policies) {
  fs.mkdirSync(path.dirname(POLICY_PATH), { recursive: true });
  fs.writeFileSync(POLICY_PATH, JSON.stringify(policies, null, 2));
}

function auditLog(message) {
  const entry = `[${new Date().toISOString()}] ${message}\n`;
  fs.mkdirSync(path.dirname(AUDIT_PATH), { recursive: true });
  fs.appendFileSync(AUDIT_PATH, entry);
}

function evaluatePolicy(policy, context) {
  if (!policy.enabled) return { triggered: false };
  
  const now = new Date();
  
  switch (policy.type) {
    case 'time': {
      if (policy.conditions.hours) {
        const hour = now.getUTCHours();
        const { start, end } = policy.conditions.hours;
        const inRange = start > end ? (hour >= start || hour < end) : (hour >= start && hour < end);
        return { triggered: inRange, reason: `Current hour: ${hour} UTC` };
      }
      if (policy.conditions.days) {
        const day = now.getUTCDay();
        return { triggered: policy.conditions.days.includes(day), reason: `Day of week: ${day}` };
      }
      break;
    }
    case 'budget': {
      const { dailySpend, monthlySpend } = context;
      if (policy.conditions.maxDailySpend && dailySpend >= policy.conditions.maxDailySpend) {
        return { triggered: true, reason: `Daily spend $${dailySpend} >= $${policy.conditions.maxDailySpend}` };
      }
      if (policy.conditions.monthlyBudget && policy.conditions.warningAt) {
        const threshold = policy.conditions.monthlyBudget * policy.conditions.warningAt;
        if (monthlySpend >= threshold) {
          return { triggered: true, reason: `Monthly spend $${monthlySpend} >= ${(policy.conditions.warningAt * 100)}% of $${policy.conditions.monthlyBudget}` };
        }
      }
      break;
    }
    case 'session': {
      if (policy.conditions.maxSessionCost && context.sessionCost >= policy.conditions.maxSessionCost) {
        return { triggered: true, reason: `Session cost $${context.sessionCost} >= $${policy.conditions.maxSessionCost}` };
      }
      if (policy.conditions.maxExchanges && context.exchanges >= policy.conditions.maxExchanges) {
        return { triggered: true, reason: `${context.exchanges} exchanges >= ${policy.conditions.maxExchanges}` };
      }
      break;
    }
    case 'task': {
      if (policy.conditions.isHeartbeat && context.isHeartbeat) {
        return { triggered: true, reason: 'Heartbeat detected' };
      }
      if (policy.conditions.isSubagent && context.isSubagent) {
        return { triggered: true, reason: 'Subagent detected' };
      }
      if (policy.conditions.keywords && context.message) {
        const msg = context.message.toLowerCase();
        const matched = policy.conditions.keywords.find(k => msg.includes(k));
        if (matched) return { triggered: true, reason: `Keyword match: "${matched}"` };
      }
      break;
    }
    case 'emergency': {
      return { triggered: true, reason: 'Emergency policy active' };
    }
  }
  
  return { triggered: false };
}

function main() {
  const args = process.argv.slice(2);
  const policies = loadPolicies();
  
  console.log(`${C.BOLD}╔══════════════════════════════════════════════════╗${C.RESET}`);
  console.log(`${C.BOLD}║  📋 Policy Engine — Cost Governance Rules       ║${C.RESET}`);
  console.log(`${C.BOLD}╚══════════════════════════════════════════════════╝${C.RESET}`);
  console.log();
  
  if (args.includes('--init')) {
    savePolicies(DEFAULT_POLICIES);
    console.log(`  ${C.GREEN}✅ Initialized ${DEFAULT_POLICIES.length} default policies${C.RESET}`);
    console.log(`  Saved: ${POLICY_PATH}`);
    return;
  }
  
  // Show all policies
  console.log(`  ${C.BOLD}── Active Policies (${policies.filter(p => p.enabled).length}/${policies.length}) ──${C.RESET}`);
  console.log();
  
  // Sort by priority (highest first)
  const sorted = [...policies].sort((a, b) => (b.priority || 0) - (a.priority || 0));
  
  console.log(`  ${'P'.padEnd(4)} ${'STATUS'.padEnd(10)} ${'ID'.padEnd(22)} ${'TYPE'.padEnd(12)} ACTION`);
  console.log(`  ${'─'.repeat(4)} ${'─'.repeat(10)} ${'─'.repeat(22)} ${'─'.repeat(12)} ${'─'.repeat(30)}`);
  
  for (const p of sorted) {
    const status = p.enabled ? `${C.GREEN}ON${C.RESET}` : `${C.RED}OFF${C.RESET}`;
    const actionStr = p.action.type === 'force-tier' ? `→ ${p.action.tier}` :
                      p.action.type === 'min-tier' ? `≥ ${p.action.tier}` :
                      p.action.type === 'downgrade-one-tier' ? '↓ one tier' :
                      p.action.type === 'alert' ? `⚠ alert` : p.action.type;
    
    console.log(`  ${String(p.priority || 0).padEnd(4)} ${(p.enabled ? '● ON' : '○ OFF').padEnd(10)} ${p.id.padEnd(22)} ${p.type.padEnd(12)} ${actionStr}`);
  }
  
  // Evaluate current state
  console.log();
  console.log(`  ${C.BOLD}── Current State Evaluation ──${C.RESET}`);
  console.log();
  
  // Simulated context (in production, reads from live state)
  const context = {
    dailySpend: 4.50,
    monthlySpend: 42.00,
    sessionCost: 2.30,
    exchanges: 8,
    isHeartbeat: false,
    isSubagent: false,
    message: 'analyze this code and refactor it',
  };
  
  let activeActions = [];
  
  for (const p of sorted) {
    const result = evaluatePolicy(p, context);
    if (result.triggered) {
      const icon = p.action.type === 'alert' ? '⚠' : '✓';
      const color = p.action.type === 'force-tier' && p.action.tier === 'free' ? C.GREEN :
                    p.action.type === 'alert' ? C.YELLOW : C.CYAN;
      console.log(`  ${color}${icon} ${p.name}${C.RESET}`);
      console.log(`    ${C.DIM}Reason: ${result.reason}${C.RESET}`);
      console.log(`    ${C.DIM}Action: ${p.action.type}${p.action.tier ? ' → ' + p.action.tier : ''}${C.RESET}`);
      activeActions.push({ ...p, reason: result.reason });
    }
  }
  
  if (activeActions.length === 0) {
    console.log(`  ${C.GREEN}✅ No policies triggered. Operating at full tier.${C.RESET}`);
  }
  
  // Show effective tier
  console.log();
  const forceTier = activeActions.find(a => a.action.type === 'force-tier');
  const minTier = activeActions.find(a => a.action.type === 'min-tier');
  
  if (forceTier) {
    console.log(`  ${C.BOLD}Effective tier: ${forceTier.action.tier.toUpperCase()}${C.RESET} (forced by: ${forceTier.id})`);
  } else if (minTier) {
    console.log(`  ${C.BOLD}Minimum tier: ${minTier.action.tier.toUpperCase()}${C.RESET} (required by: ${minTier.id})`);
  } else {
    console.log(`  ${C.BOLD}Effective tier: PREMIUM${C.RESET} (no restrictions active)`);
  }
  
  // Audit trail
  auditLog(`Policy check: ${activeActions.length} triggered, context: daily=$${context.dailySpend} monthly=$${context.monthlySpend}`);
  
  console.log();
  console.log(`  ${C.BOLD}Commands:${C.RESET}`);
  console.log(`    node policy-engine.js --init            Initialize default policies`);
  console.log(`    node policy-engine.js --list            List all policies`);
  console.log(`    node policy-engine.js --check           Evaluate current state`);
  console.log(`  ${C.DIM}Policies: ${POLICY_PATH}${C.RESET}`);
  console.log(`  ${C.DIM}Audit log: ${AUDIT_PATH}${C.RESET}`);
}

main();
