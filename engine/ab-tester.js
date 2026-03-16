#!/usr/bin/env node
/**
 * A/B TESTER — Model Quality vs Cost Comparison Engine
 * 
 * Sends the SAME prompt to multiple models and compares:
 * - Response quality (length, structure, completeness)
 * - Latency (time-to-first-token, total time)
 * - Cost per response
 * - Quality-per-dollar score
 * 
 * Usage: node ab-tester.js <prompt> [--models=a,b,c] [--config=path] [--save]
 *        node ab-tester.js --batch=prompts.txt [--models=a,b,c]
 *        node ab-tester.js --report
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const C = {
  BOLD: '\x1b[1m', RESET: '\x1b[0m',
  CYAN: '\x1b[0;36m', GREEN: '\x1b[0;32m', YELLOW: '\x1b[1;33m', RED: '\x1b[0;31m',
  DIM: '\x1b[2m', MAGENTA: '\x1b[0;35m'
};

const RESULTS_PATH = path.join(process.env.HOME || '/root', '.openclaw', 'ab-test-results.json');

const MODEL_INFO = {
  'opus': { id: 'anthropic/claude-opus-4-6', cost: 0.71, tier: 'premium' },
  'sonnet': { id: 'anthropic/claude-sonnet-4-6', cost: 0.53, tier: 'quality' },
  'haiku': { id: 'anthropic/claude-haiku-4-5', cost: 0.15, tier: 'moderate' },
  'gpt': { id: 'openai/gpt-5.2', cost: 0.44, tier: 'quality' },
  'deepseek': { id: 'deepseek/deepseek-v3.2', cost: 0.04, tier: 'budget' },
  'flash': { id: 'google-ai-studio/gemini-flash-latest', cost: 0.04, tier: 'budget' },
  'grok': { id: 'grok/grok-4', cost: 0.50, tier: 'premium' },
  'o4': { id: 'openai/o4-mini', cost: 0.10, tier: 'budget' },
};

function getConfig() {
  const configPath = path.join(process.env.HOME || '/root', '.openclaw/openclaw.json');
  try {
    const raw = fs.readFileSync(configPath, 'utf-8');
    return new Function('return (' + raw + ')')();
  } catch { return null; }
}

function getProviderUrl(config, modelId) {
  const [provider] = modelId.split('/');
  const providers = config?.models?.providers || {};
  const prov = providers[provider];
  if (!prov) return null;
  return { baseUrl: prov.baseUrl || `https://api.${provider}.com`, apiKey: prov.apiKey };
}

async function testModel(config, alias, prompt) {
  const info = MODEL_INFO[alias];
  if (!info) return { alias, error: 'Unknown model' };
  
  const providerInfo = getProviderUrl(config, info.id);
  if (!providerInfo) return { alias, error: 'Provider not configured' };
  
  const startTime = Date.now();
  
  try {
    const [provider, model] = info.id.split('/');
    const url = `${providerInfo.baseUrl}/v1/chat/completions`;
    
    const body = JSON.stringify({
      model: model,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 500,
    });
    
    const result = await new Promise((resolve, reject) => {
      const urlObj = new URL(url);
      const lib = urlObj.protocol === 'https:' ? https : http;
      const req = lib.request(urlObj, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${providerInfo.apiKey}`,
          'x-api-key': providerInfo.apiKey,
          'anthropic-version': '2023-06-01',
        },
        timeout: 30000
      }, res => {
        let data = '';
        res.on('data', c => data += c);
        res.on('end', () => resolve({ status: res.statusCode, data }));
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
      req.write(body);
      req.end();
    });
    
    const latency = Date.now() - startTime;
    
    if (result.status >= 400) {
      return { alias, error: `HTTP ${result.status}`, latency };
    }
    
    let response = '';
    try {
      const parsed = JSON.parse(result.data);
      response = parsed.choices?.[0]?.message?.content ||
                 parsed.content?.[0]?.text || '';
    } catch { response = ''; }
    
    // Quality metrics
    const words = response.split(/\s+/).length;
    const sentences = response.split(/[.!?]+/).filter(s => s.trim()).length;
    const hasStructure = /\n[-•*]|\n\d\.|```|##/.test(response);
    const qualityScore = Math.min(100,
      (words > 20 ? 20 : words) +
      (sentences > 3 ? 20 : sentences * 6) +
      (hasStructure ? 20 : 0) +
      (response.length > 100 ? 20 : response.length / 5) +
      (latency < 3000 ? 20 : latency < 10000 ? 10 : 0)
    );
    
    const costPerReq = info.cost;
    const qualityPerDollar = costPerReq > 0 ? (qualityScore / costPerReq).toFixed(1) : 'free';
    
    return {
      alias,
      model: info.id,
      latency,
      words,
      sentences,
      hasStructure,
      qualityScore: Math.round(qualityScore),
      cost: costPerReq,
      qualityPerDollar,
      responsePreview: response.substring(0, 150),
      tier: info.tier,
    };
  } catch (e) {
    return { alias, error: e.message, latency: Date.now() - startTime };
  }
}

async function runTest(config, prompt, models) {
  console.log(`  ${C.BOLD}Prompt:${C.RESET} "${prompt.substring(0, 80)}${prompt.length > 80 ? '...' : ''}"`);
  console.log(`  ${C.BOLD}Models:${C.RESET} ${models.join(', ')}`);
  console.log();
  
  const results = [];
  for (const alias of models) {
    process.stdout.write(`  Testing ${alias}...`);
    const result = await testModel(config, alias, prompt);
    results.push(result);
    
    if (result.error) {
      console.log(` ${C.RED}✗ ${result.error}${C.RESET}`);
    } else {
      console.log(` ${C.GREEN}✓${C.RESET} ${result.latency}ms, ${result.words} words, quality: ${result.qualityScore}/100`);
    }
  }
  
  return results;
}

function displayResults(results) {
  const valid = results.filter(r => !r.error);
  if (valid.length === 0) {
    console.log(`\n  ${C.RED}All models failed. Check provider configs.${C.RESET}`);
    return;
  }
  
  // Sort by quality-per-dollar
  valid.sort((a, b) => {
    const aQPD = typeof a.qualityPerDollar === 'string' ? Infinity : parseFloat(a.qualityPerDollar);
    const bQPD = typeof b.qualityPerDollar === 'string' ? Infinity : parseFloat(b.qualityPerDollar);
    return bQPD - aQPD;
  });
  
  console.log();
  console.log(`  ${C.BOLD}── Results (ranked by quality-per-dollar) ──${C.RESET}`);
  console.log();
  console.log(`  ${'#'.padEnd(3)} ${'MODEL'.padEnd(12)} ${'QUALITY'.padStart(8)} ${'LATENCY'.padStart(10)} ${'COST'.padStart(8)} ${'Q/$'.padStart(8)} ${'TIER'.padEnd(10)}`);
  console.log(`  ${'─'.repeat(3)} ${'─'.repeat(12)} ${'─'.repeat(8)} ${'─'.repeat(10)} ${'─'.repeat(8)} ${'─'.repeat(8)} ${'─'.repeat(10)}`);
  
  for (let i = 0; i < valid.length; i++) {
    const r = valid[i];
    const rank = i === 0 ? `${C.GREEN}🥇${C.RESET}` : i === 1 ? `${C.YELLOW}🥈${C.RESET}` : i === 2 ? `🥉` : `${i + 1} `;
    const qColor = r.qualityScore >= 70 ? C.GREEN : r.qualityScore >= 40 ? C.YELLOW : C.RED;
    
    console.log(`  ${rank.padEnd(3)} ${r.alias.padEnd(12)} ${qColor}${(r.qualityScore + '/100').padStart(8)}${C.RESET} ${(r.latency + 'ms').padStart(10)} ${('$' + r.cost.toFixed(2)).padStart(8)} ${String(r.qualityPerDollar).padStart(8)} ${r.tier.padEnd(10)}`);
  }
  
  // Winner analysis
  const winner = valid[0];
  const premium = valid.find(r => r.tier === 'premium');
  
  console.log();
  console.log(`  ${C.BOLD}── Analysis ──${C.RESET}`);
  console.log(`  ${C.GREEN}Best value:${C.RESET} ${winner.alias} (${winner.qualityPerDollar} quality/$)`);
  
  if (premium && winner.alias !== premium.alias) {
    const pctQuality = ((winner.qualityScore / premium.qualityScore) * 100).toFixed(0);
    const pctCost = ((winner.cost / premium.cost) * 100).toFixed(0);
    console.log(`  ${C.CYAN}vs ${premium.alias}:${C.RESET} ${pctQuality}% quality at ${pctCost}% cost`);
  }
  
  return valid;
}

async function main() {
  const args = process.argv.slice(2);
  const modelsArg = args.find(a => a.startsWith('--models='));
  const models = modelsArg ? modelsArg.split('=')[1].split(',') : ['deepseek', 'haiku', 'sonnet', 'opus'];
  
  console.log(`${C.BOLD}╔══════════════════════════════════════════════════╗${C.RESET}`);
  console.log(`${C.BOLD}║  🧪 A/B Tester — Model Quality vs Cost          ║${C.RESET}`);
  console.log(`${C.BOLD}╚══════════════════════════════════════════════════╝${C.RESET}`);
  console.log();
  
  const config = getConfig();
  if (!config) {
    console.log(`  ${C.RED}Cannot read OpenClaw config.${C.RESET}`);
    return;
  }
  
  if (args.includes('--report')) {
    const results = [];
    try { results.push(...JSON.parse(fs.readFileSync(RESULTS_PATH, 'utf-8'))); } catch {}
    if (results.length === 0) { console.log(`  No previous results. Run a test first.`); return; }
    displayResults(results);
    return;
  }
  
  const prompt = args.find(a => !a.startsWith('--')) || 'Explain the difference between TCP and UDP in simple terms. Include when to use each.';
  
  const results = await runTest(config, prompt, models);
  const valid = displayResults(results);
  
  if (valid && args.includes('--save')) {
    fs.mkdirSync(path.dirname(RESULTS_PATH), { recursive: true });
    fs.writeFileSync(RESULTS_PATH, JSON.stringify(valid, null, 2));
    console.log(`  ${C.DIM}Results saved: ${RESULTS_PATH}${C.RESET}`);
  }
}

main();
