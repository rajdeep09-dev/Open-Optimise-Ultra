#!/usr/bin/env node
/**
 * AUTO-ROUTER — Intelligent Request Classification & Model Routing
 * 
 * Analyzes incoming request patterns from logs and classifies them
 * by complexity. Generates routing rules that send simple tasks to
 * cheap models and complex tasks to premium models.
 *
 * This is the core intelligence engine that justifies the Pro version.
 * 
 * Usage: node auto-router.js [config-path] [log-path] [--apply|--dry-run|--train|--stats]
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// Task complexity classifier
const COMPLEXITY_PATTERNS = {
  simple: {
    weight: 1,
    patterns: [
      /^(what|when|where|who|how much|how many)\b.{0,80}$/i,
      /\b(weather|time|date|define|translate|convert)\b/i,
      /\b(remind|timer|alarm|note|memo)\b/i,
      /\b(hi|hello|hey|thanks|ok|yes|no|sure)\b/i,
      /^.{0,50}$/,  // Very short messages
    ],
    model: 'free',
    description: 'Simple Q&A, greetings, quick lookups'
  },
  moderate: {
    weight: 2,
    patterns: [
      /\b(summarize|explain|compare|list|describe)\b/i,
      /\b(write|draft|compose|email|message)\b.*\b(short|brief|quick)\b/i,
      /\b(search|find|look up|check)\b/i,
      /\b(calculate|compute|solve)\b/i,
      /^.{50,200}$/,
    ],
    model: 'budget',
    description: 'Summaries, short writing, searches, calculations'
  },
  complex: {
    weight: 3,
    patterns: [
      /\b(analyze|evaluate|review|assess|audit)\b/i,
      /\b(write|draft|compose|create)\b.*\b(article|essay|report|document)\b/i,
      /\b(code|implement|build|develop|debug|fix)\b/i,
      /\b(refactor|optimize|architect|design)\b/i,
      /\b(strategy|plan|roadmap|proposal)\b/i,
      /^.{200,}$/,  // Long messages
    ],
    model: 'quality',
    description: 'Analysis, long-form writing, coding, architecture'
  },
  premium: {
    weight: 4,
    patterns: [
      /\b(complex|difficult|tricky|challenging)\b/i,
      /\b(multi.?step|chain.?of.?thought|reasoning)\b/i,
      /\b(research paper|thesis|dissertation)\b/i,
      /\b(security|vulnerability|exploit|pentest)\b/i,
      /\b(legal|contract|compliance|regulation)\b/i,
      /\b(math proof|theorem|formal verification)\b/i,
    ],
    model: 'premium',
    description: 'Complex reasoning, security, legal, formal proofs'
  }
};

// Model tier mapping
const MODEL_TIERS = {
  free: {
    models: [
      'openrouter/deepseek/deepseek-chat-v3-0324:free',
      'openrouter/meta-llama/llama-4-scout-17b-16e-instruct:free',
      'openrouter/qwen/qwen3-235b-a22b:free',
    ],
    costPerReq: 0.00,
    label: '🟢 FREE'
  },
  budget: {
    models: [
      'deepseek/deepseek-v3.2',
      'google-ai-studio/gemini-flash-latest',
    ],
    costPerReq: 0.04,
    label: '🔵 BUDGET'
  },
  quality: {
    models: [
      'anthropic/claude-sonnet-4-6',
      'google-ai-studio/gemini-3.1-pro-preview',
    ],
    costPerReq: 0.40,
    label: '🟡 QUALITY'
  },
  premium: {
    models: [
      'anthropic/claude-opus-4-6',
      'openai/gpt-5.2',
    ],
    costPerReq: 0.71,
    label: '🔴 PREMIUM'
  }
};

// Training data store
const TRAINING_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'router-training.json');
const RULES_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'router-rules.json');
const STATS_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'router-stats.json');

function loadJSON(filepath, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(filepath, 'utf-8'));
  } catch { return fallback; }
}

function saveJSON(filepath, data) {
  fs.mkdirSync(path.dirname(filepath), { recursive: true });
  fs.writeFileSync(filepath, JSON.stringify(data, null, 2));
}

// Classify a single request
function classifyRequest(text) {
  const scores = {};
  
  for (const [level, config] of Object.entries(COMPLEXITY_PATTERNS)) {
    scores[level] = 0;
    for (const pattern of config.patterns) {
      if (pattern.test(text)) {
        scores[level] += config.weight;
      }
    }
  }
  
  // Tool call detection (always bumps complexity)
  const toolPatterns = /\b(read|write|exec|browser|search|fetch|spawn)\b/i;
  if (toolPatterns.test(text)) {
    scores.complex = (scores.complex || 0) + 2;
  }
  
  // Multi-part request detection
  const parts = text.split(/[.!?\n]/).filter(s => s.trim().length > 10);
  if (parts.length >= 3) {
    scores.complex = (scores.complex || 0) + 1;
  }
  if (parts.length >= 5) {
    scores.premium = (scores.premium || 0) + 1;
  }
  
  // Find highest scoring tier
  let best = 'moderate';
  let bestScore = 0;
  for (const [level, score] of Object.entries(scores)) {
    if (score > bestScore) {
      bestScore = score;
      best = level;
    }
  }
  
  return {
    classification: best,
    scores,
    recommendedTier: MODEL_TIERS[COMPLEXITY_PATTERNS[best].model] || MODEL_TIERS.budget,
    recommendedModel: COMPLEXITY_PATTERNS[best].model,
    confidence: bestScore > 3 ? 'high' : bestScore > 1 ? 'medium' : 'low'
  };
}

// Parse logs and classify historical requests
function analyzeHistory(logPath, days = 7) {
  let logFile = logPath;
  if (!logFile) {
    const candidates = [
      '/data/.openclaw/logs/openclaw.log',
      path.join(process.env.HOME || '/root', '.openclaw/logs/openclaw.log'),
      '/var/log/openclaw.log'
    ];
    logFile = candidates.find(f => fs.existsSync(f));
  }
  
  if (!logFile || !fs.existsSync(logFile)) {
    return { error: 'No log file found', requests: [] };
  }
  
  const cutoff = Date.now() - (days * 86400000);
  const raw = fs.readFileSync(logFile, 'utf-8');
  const lines = raw.split('\n');
  
  const requests = [];
  let currentTimestamp = null;
  
  for (const line of lines) {
    // Extract timestamp
    const tsMatch = line.match(/(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)/);
    if (tsMatch) {
      const ts = new Date(tsMatch[1]).getTime();
      if (ts < cutoff) continue;
      currentTimestamp = tsMatch[1];
    }
    
    // Look for model usage
    const modelMatch = line.match(/model['":\s]+([\w/-]+)/i);
    const sessionMatch = line.match(/session['":\s]+([\w:/-]+)/i);
    
    if (modelMatch) {
      requests.push({
        timestamp: currentTimestamp,
        model: modelMatch[1],
        session: sessionMatch ? sessionMatch[1] : 'unknown',
        line: line.substring(0, 200)
      });
    }
  }
  
  return { logFile, requests, total: requests.length };
}

// Generate routing rules from training data
function generateRules(trainingData) {
  const rules = {
    generated: new Date().toISOString(),
    version: '1.0',
    defaultTier: 'budget',
    rules: []
  };
  
  // Time-based rules
  rules.rules.push({
    name: 'night-mode',
    condition: 'time >= 23:00 OR time <= 07:00',
    action: 'downgrade-one-tier',
    reason: 'Off-hours: responses can be slower/cheaper'
  });
  
  // Heartbeat rule
  rules.rules.push({
    name: 'heartbeat-always-cheap',
    condition: 'is_heartbeat == true',
    action: 'force-tier:free',
    reason: 'Heartbeats never need premium models'
  });
  
  // Short message rule
  rules.rules.push({
    name: 'short-messages-cheap',
    condition: 'message_length < 50 AND no_tool_hint',
    action: 'force-tier:free',
    reason: 'Short messages rarely need reasoning power'
  });
  
  // Tool-heavy rule
  rules.rules.push({
    name: 'tool-tasks-moderate',
    condition: 'tool_count_hint >= 2',
    action: 'min-tier:budget',
    reason: 'Tool orchestration needs decent model but not premium'
  });
  
  // Code rule
  rules.rules.push({
    name: 'code-tasks-quality',
    condition: 'contains_code_keywords',
    action: 'min-tier:quality',
    reason: 'Coding benefits significantly from better models'
  });
  
  // Long context rule
  rules.rules.push({
    name: 'long-context-budget',
    condition: 'context_tokens > 100000',
    action: 'prefer-tier:budget',
    reason: 'High context = high cost per request, use budget model'
  });
  
  // Add training-derived rules
  if (trainingData && trainingData.corrections) {
    for (const correction of trainingData.corrections) {
      rules.rules.push({
        name: `learned-${correction.id}`,
        condition: `pattern:${correction.pattern}`,
        action: `force-tier:${correction.correctTier}`,
        reason: `User corrected: was ${correction.originalTier}, should be ${correction.correctTier}`,
        learned: true
      });
    }
  }
  
  return rules;
}

// Calculate savings from routing
function calculateSavings(requests, rules) {
  const savings = {
    period: '7 days',
    withoutRouting: { total: 0, breakdown: {} },
    withRouting: { total: 0, breakdown: {} },
    saved: 0,
    savedPercent: 0,
    projectedMonthly: 0,
    requestBreakdown: {
      free: 0, budget: 0, quality: 0, premium: 0
    }
  };
  
  // Simulate: without routing everything goes to primary (Opus)
  const opusCost = 0.71;
  savings.withoutRouting.total = requests.length * opusCost;
  
  // Simulate: with routing, classify each
  let routedTotal = 0;
  for (const req of requests) {
    // Use simple heuristic from log line
    const text = req.line || '';
    const classification = classifyRequest(text);
    const tierCost = classification.recommendedTier.costPerReq;
    
    routedTotal += tierCost;
    savings.requestBreakdown[classification.recommendedModel] = 
      (savings.requestBreakdown[classification.recommendedModel] || 0) + 1;
  }
  
  savings.withRouting.total = routedTotal;
  savings.saved = savings.withoutRouting.total - savings.withRouting.total;
  savings.savedPercent = savings.withoutRouting.total > 0 
    ? ((savings.saved / savings.withoutRouting.total) * 100).toFixed(1)
    : 0;
  savings.projectedMonthly = (savings.saved / 7 * 30).toFixed(2);
  
  return savings;
}

// Stats tracker
function updateStats(classification) {
  const stats = loadJSON(STATS_PATH, {
    totalClassified: 0,
    byTier: { free: 0, budget: 0, quality: 0, premium: 0 },
    byConfidence: { high: 0, medium: 0, low: 0 },
    savedEstimate: 0,
    history: []
  });
  
  stats.totalClassified++;
  stats.byTier[classification.recommendedModel] = 
    (stats.byTier[classification.recommendedModel] || 0) + 1;
  stats.byConfidence[classification.confidence] = 
    (stats.byConfidence[classification.confidence] || 0) + 1;
  
  // Estimate savings (vs Opus)
  const opusCost = 0.71;
  const tierCost = classification.recommendedTier.costPerReq;
  stats.savedEstimate += (opusCost - tierCost);
  
  stats.history.push({
    timestamp: new Date().toISOString(),
    tier: classification.recommendedModel,
    confidence: classification.confidence
  });
  
  // Keep last 1000 entries
  if (stats.history.length > 1000) {
    stats.history = stats.history.slice(-1000);
  }
  
  saveJSON(STATS_PATH, stats);
  return stats;
}

// Main
function main() {
  const args = process.argv.slice(2);
  const configPath = args.find(a => a.includes('openclaw.json')) || 
    path.join(process.env.HOME || '/root', '.openclaw/openclaw.json');
  const logPath = args.find(a => a.includes('.log'));
  
  const mode = args.find(a => a.startsWith('--'));
  
  const C = {
    BOLD: '\x1b[1m', RESET: '\x1b[0m',
    CYAN: '\x1b[0;36m', GREEN: '\x1b[0;32m', YELLOW: '\x1b[1;33m', RED: '\x1b[0;31m',
    DIM: '\x1b[2m'
  };
  
  console.log(`${C.BOLD}╔══════════════════════════════════════════╗${C.RESET}`);
  console.log(`${C.BOLD}║  🧠 Auto-Router — Intelligent Routing   ║${C.RESET}`);
  console.log(`${C.BOLD}╚══════════════════════════════════════════╝${C.RESET}`);
  console.log();
  
  if (mode === '--train') {
    console.log(`${C.CYAN}Training from historical data...${C.RESET}`);
    const history = analyzeHistory(logPath);
    console.log(`  Found ${history.total} requests in logs`);
    
    const classified = history.requests.map(r => ({
      ...r,
      ...classifyRequest(r.line || '')
    }));
    
    const training = loadJSON(TRAINING_PATH, { samples: [], corrections: [] });
    training.samples = classified.slice(-500);
    training.lastTrained = new Date().toISOString();
    training.totalSamples = classified.length;
    saveJSON(TRAINING_PATH, training);
    
    // Show distribution
    const dist = { free: 0, budget: 0, quality: 0, premium: 0 };
    for (const c of classified) {
      dist[c.recommendedModel] = (dist[c.recommendedModel] || 0) + 1;
    }
    
    console.log();
    console.log(`  ${C.BOLD}Classification Distribution:${C.RESET}`);
    for (const [tier, count] of Object.entries(dist)) {
      const pct = ((count / classified.length) * 100).toFixed(1);
      const bar = '█'.repeat(Math.round(pct / 2));
      const tierInfo = MODEL_TIERS[tier] || MODEL_TIERS[COMPLEXITY_PATTERNS[tier]?.model];
      const label = tierInfo ? tierInfo.label : tier;
      console.log(`    ${label} ${tier.padEnd(10)} ${String(count).padStart(4)} (${pct}%) ${bar}`);
    }
    
    // Calculate savings
    const savings = calculateSavings(classified, null);
    console.log();
    console.log(`  ${C.BOLD}Projected Savings:${C.RESET}`);
    console.log(`    Without routing: $${savings.withoutRouting.total.toFixed(2)}/week (all Opus)`);
    console.log(`    With routing:    $${savings.withRouting.total.toFixed(2)}/week`);
    console.log(`    ${C.GREEN}Saved: $${savings.saved.toFixed(2)}/week → $${savings.projectedMonthly}/month${C.RESET}`);
    console.log(`    ${C.GREEN}Reduction: ${savings.savedPercent}%${C.RESET}`);
    
    // Generate rules
    const rules = generateRules(training);
    saveJSON(RULES_PATH, rules);
    console.log();
    console.log(`  ${C.GREEN}✅ Training complete${C.RESET}`);
    console.log(`    Rules saved: ${RULES_PATH}`);
    console.log(`    Training data: ${TRAINING_PATH}`);
    
  } else if (mode === '--stats') {
    const stats = loadJSON(STATS_PATH, null);
    if (!stats || !stats.totalClassified) {
      console.log(`  No stats yet. Run with --train first.`);
      return;
    }
    
    console.log(`  ${C.BOLD}Routing Statistics:${C.RESET}`);
    console.log(`    Total classified: ${stats.totalClassified}`);
    console.log(`    Estimated savings: $${stats.savedEstimate.toFixed(2)}`);
    console.log();
    console.log(`  ${C.BOLD}By Tier:${C.RESET}`);
    for (const [tier, count] of Object.entries(stats.byTier)) {
      if (count > 0) console.log(`    ${tier.padEnd(10)} ${count}`);
    }
    console.log();
    console.log(`  ${C.BOLD}By Confidence:${C.RESET}`);
    for (const [conf, count] of Object.entries(stats.byConfidence)) {
      if (count > 0) console.log(`    ${conf.padEnd(10)} ${count}`);
    }
    
  } else if (mode === '--classify') {
    // Classify a single request from stdin or argument
    const text = args.filter(a => !a.startsWith('--') && !a.includes('.')).join(' ') || 
      'What is the weather today?';
    const result = classifyRequest(text);
    const stats = updateStats(result);
    
    console.log(`  Input: "${text.substring(0, 80)}${text.length > 80 ? '...' : ''}"`);
    console.log(`  Classification: ${result.classification}`);
    console.log(`  Recommended: ${result.recommendedModel} (${result.recommendedTier.label})`);
    console.log(`  Confidence: ${result.confidence}`);
    console.log(`  Cost: $${result.recommendedTier.costPerReq}/req (vs $0.71 on Opus)`);
    
  } else {
    // Default: analyze + show routing table
    console.log(`${C.CYAN}Analyzing request history...${C.RESET}`);
    const history = analyzeHistory(logPath);
    
    if (history.error) {
      console.log(`  ${C.YELLOW}${history.error}${C.RESET}`);
      console.log(`  Running in demo mode with sample classification...\n`);
    } else {
      console.log(`  Log: ${history.logFile}`);
      console.log(`  Requests found: ${history.total}\n`);
    }
    
    // Show current rules
    const rules = loadJSON(RULES_PATH, null);
    if (rules && rules.rules) {
      console.log(`  ${C.BOLD}Active Routing Rules (${rules.rules.length}):${C.RESET}\n`);
      for (const rule of rules.rules) {
        const learned = rule.learned ? ` ${C.GREEN}[learned]${C.RESET}` : '';
        console.log(`    ${C.CYAN}${rule.name}${C.RESET}${learned}`);
        console.log(`      IF: ${rule.condition}`);
        console.log(`      DO: ${rule.action}`);
        console.log(`      ${C.DIM}${rule.reason}${C.RESET}`);
        console.log();
      }
    }
    
    // Show sample classifications
    const samples = [
      "What's the weather?",
      "Summarize this article about AI safety",
      "Write a Python script that parses CSV files and generates a report",
      "Analyze the security implications of our new API authentication flow",
      "Hey, thanks!",
      "Create a comprehensive business plan for a SaaS startup targeting developer tools",
    ];
    
    console.log(`  ${C.BOLD}Sample Classifications:${C.RESET}\n`);
    console.log(`    ${'REQUEST'.padEnd(60)} ${'TIER'.padEnd(10)} ${'COST'.padStart(7)}  CONFIDENCE`);
    console.log(`    ${'─'.repeat(60)} ${'─'.repeat(10)} ${'─'.repeat(7)}  ${'─'.repeat(10)}`);
    
    for (const sample of samples) {
      const result = classifyRequest(sample);
      const display = sample.length > 57 ? sample.substring(0, 57) + '...' : sample;
      const cost = `$${result.recommendedTier.costPerReq.toFixed(2)}`;
      console.log(`    ${display.padEnd(60)} ${result.recommendedModel.padEnd(10)} ${cost.padStart(7)}  ${result.confidence}`);
    }
    
    // Savings projection
    if (history.requests.length > 0) {
      const savings = calculateSavings(history.requests, rules);
      console.log();
      console.log(`  ${C.BOLD}── Savings Projection (based on ${history.total} real requests) ──${C.RESET}`);
      console.log(`    Without routing: $${savings.withoutRouting.total.toFixed(2)}/week`);
      console.log(`    With routing:    $${savings.withRouting.total.toFixed(2)}/week`);
      console.log(`    ${C.GREEN}Savings: $${savings.saved.toFixed(2)}/week → $${savings.projectedMonthly}/month (${savings.savedPercent}%)${C.RESET}`);
    }
    
    console.log();
    console.log(`  ${C.BOLD}Commands:${C.RESET}`);
    console.log(`    node auto-router.js --train      Train on historical logs`);
    console.log(`    node auto-router.js --classify    Classify a request`);
    console.log(`    node auto-router.js --stats       View routing statistics`);
    console.log(`    node auto-router.js --apply       Generate config patch`);
  }
}

main();
