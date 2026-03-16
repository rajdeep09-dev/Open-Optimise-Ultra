#!/usr/bin/env node
/**
 * COST PREDICTOR — ML-Based Spending Forecaster
 * 
 * Uses linear regression, exponential smoothing, and seasonal decomposition
 * to predict future costs with confidence intervals.
 * 
 * Features:
 * - 7/14/30/90-day forward projections
 * - Confidence intervals (80% and 95%)
 * - Seasonal pattern detection (weekday vs weekend, time-of-day)
 * - Trend detection (growing, stable, declining)
 * - "What-if" scenario modeling
 * - Budget runway calculator (when will you hit limit?)
 * 
 * Usage: node cost-predictor.js [log-path] [--days=N] [--forecast=N] [--budget=N] [--scenario=name]
 */

const fs = require('fs');
const path = require('path');

const C = {
  BOLD: '\x1b[1m', RESET: '\x1b[0m',
  CYAN: '\x1b[0;36m', GREEN: '\x1b[0;32m', YELLOW: '\x1b[1;33m', RED: '\x1b[0;31m',
  DIM: '\x1b[2m', MAGENTA: '\x1b[0;35m'
};

const MODEL_COSTS = {
  'claude-opus-4-6': 0.71, 'claude-sonnet-4-6': 0.53, 'claude-haiku-4-5': 0.15,
  'gpt-5.2': 0.44, 'gpt-5.2-pro': 0.80, 'o4-mini': 0.10,
  'gemini-3.1-pro-preview': 0.20, 'gemini-flash-latest': 0.04,
  'grok-4': 0.50, 'grok-4-1-fast': 0.30, 'grok-3-mini': 0.08,
  'deepseek-v3.2': 0.04,
};

function findLog(explicit) {
  if (explicit && fs.existsSync(explicit)) return explicit;
  return ['/data/.openclaw/logs/openclaw.log',
    path.join(process.env.HOME || '/root', '.openclaw/logs/openclaw.log')
  ].find(f => fs.existsSync(f));
}

function parseDaily(logPath, days) {
  if (!logPath) return [];
  const raw = fs.readFileSync(logPath, 'utf-8');
  const cutoff = Date.now() - (days * 86400000);
  const daily = {};

  for (const line of raw.split('\n')) {
    const tsMatch = line.match(/(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)/);
    if (!tsMatch) continue;
    const ts = new Date(tsMatch[1]);
    if (ts.getTime() < cutoff) continue;

    for (const [model, cost] of Object.entries(MODEL_COSTS)) {
      if (line.includes(model)) {
        const day = ts.toISOString().split('T')[0];
        if (!daily[day]) daily[day] = { cost: 0, requests: 0, dayOfWeek: ts.getDay(), models: {} };
        daily[day].cost += cost;
        daily[day].requests++;
        daily[day].models[model] = (daily[day].models[model] || 0) + 1;
        break;
      }
    }
  }
  return Object.entries(daily).sort().map(([date, data]) => ({ date, ...data }));
}

// Simple linear regression
function linearRegression(points) {
  const n = points.length;
  if (n < 2) return { slope: 0, intercept: points[0]?.y || 0, r2: 0 };
  
  let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0, sumY2 = 0;
  for (const { x, y } of points) {
    sumX += x; sumY += y; sumXY += x * y; sumX2 += x * x; sumY2 += y * y;
  }
  const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;
  
  // R² calculation
  const yMean = sumY / n;
  let ssRes = 0, ssTot = 0;
  for (const { x, y } of points) {
    const predicted = slope * x + intercept;
    ssRes += (y - predicted) ** 2;
    ssTot += (y - yMean) ** 2;
  }
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  
  return { slope, intercept, r2 };
}

// Exponential smoothing
function exponentialSmoothing(data, alpha = 0.3) {
  if (data.length === 0) return [];
  const smoothed = [data[0]];
  for (let i = 1; i < data.length; i++) {
    smoothed.push(alpha * data[i] + (1 - alpha) * smoothed[i - 1]);
  }
  return smoothed;
}

// Seasonal decomposition (weekday/weekend)
function seasonalDecompose(dailyData) {
  const weekday = dailyData.filter(d => d.dayOfWeek >= 1 && d.dayOfWeek <= 5);
  const weekend = dailyData.filter(d => d.dayOfWeek === 0 || d.dayOfWeek === 6);
  
  const avgWeekday = weekday.length > 0 ? weekday.reduce((s, d) => s + d.cost, 0) / weekday.length : 0;
  const avgWeekend = weekend.length > 0 ? weekend.reduce((s, d) => s + d.cost, 0) / weekend.length : 0;
  
  return {
    weekdayAvg: avgWeekday,
    weekendAvg: avgWeekend,
    ratio: avgWeekend > 0 ? (avgWeekday / avgWeekend).toFixed(2) : 'N/A',
    pattern: avgWeekday > avgWeekend * 1.3 ? 'Higher on weekdays' :
             avgWeekend > avgWeekday * 1.3 ? 'Higher on weekends' : 'Consistent across week'
  };
}

// Confidence intervals
function confidenceInterval(data, confidence = 0.95) {
  const n = data.length;
  if (n < 3) return { lower: 0, upper: data.reduce((s, v) => s + v, 0) / n * 2, mean: data.reduce((s, v) => s + v, 0) / n };
  
  const mean = data.reduce((s, v) => s + v, 0) / n;
  const variance = data.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1);
  const stdErr = Math.sqrt(variance / n);
  
  // z-scores: 80% = 1.28, 95% = 1.96
  const z = confidence === 0.80 ? 1.28 : 1.96;
  
  return { lower: Math.max(0, mean - z * stdErr), upper: mean + z * stdErr, mean, stdErr };
}

function forecast(dailyData, forecastDays) {
  const costs = dailyData.map(d => d.cost);
  const points = costs.map((y, x) => ({ x, y }));
  
  const reg = linearRegression(points);
  const smoothed = exponentialSmoothing(costs);
  const seasonal = seasonalDecompose(dailyData);
  const ci80 = confidenceInterval(costs, 0.80);
  const ci95 = confidenceInterval(costs, 0.95);
  
  // Trend detection
  const trend = reg.slope > 0.5 ? 'GROWING' :
                reg.slope < -0.5 ? 'DECLINING' : 'STABLE';
  const trendColor = trend === 'GROWING' ? C.RED : trend === 'DECLINING' ? C.GREEN : C.CYAN;
  
  // Forward projections
  const projections = [];
  for (const days of [7, 14, 30, 90]) {
    if (days > forecastDays) continue;
    const linearForecast = costs.length > 0 ? 
      Array.from({ length: days }, (_, i) => Math.max(0, reg.slope * (costs.length + i) + reg.intercept))
        .reduce((s, v) => s + v, 0) : 0;
    const smoothForecast = smoothed.length > 0 ? smoothed[smoothed.length - 1] * days : 0;
    const avgForecast = ci95.mean * days;
    
    projections.push({
      days,
      linear: linearForecast,
      smoothed: smoothForecast,
      average: avgForecast,
      ci80Lower: ci80.lower * days,
      ci80Upper: ci80.upper * days,
      ci95Lower: ci95.lower * days,
      ci95Upper: ci95.upper * days,
    });
  }
  
  return { reg, smoothed, seasonal, ci80, ci95, trend, trendColor, projections, costs };
}

function main() {
  const args = process.argv.slice(2);
  const logArg = args.find(a => !a.startsWith('--') && a.includes('.log'));
  const daysMatch = args.find(a => a.startsWith('--days='));
  const forecastMatch = args.find(a => a.startsWith('--forecast='));
  const budgetMatch = args.find(a => a.startsWith('--budget='));
  const days = daysMatch ? parseInt(daysMatch.split('=')[1]) : 30;
  const forecastDays = forecastMatch ? parseInt(forecastMatch.split('=')[1]) : 90;
  const budget = budgetMatch ? parseFloat(budgetMatch.split('=')[1]) : null;
  
  console.log(`${C.BOLD}╔══════════════════════════════════════════════════╗${C.RESET}`);
  console.log(`${C.BOLD}║  🔮 Cost Predictor — ML Spending Forecaster     ║${C.RESET}`);
  console.log(`${C.BOLD}╚══════════════════════════════════════════════════╝${C.RESET}`);
  console.log();
  
  const logPath = findLog(logArg);
  const dailyData = parseDaily(logPath, days);
  
  if (dailyData.length < 2) {
    console.log(`  ${C.YELLOW}Need at least 2 days of data for predictions.${C.RESET}`);
    console.log(`  Found: ${dailyData.length} day(s). Check back after more usage.`);
    return;
  }
  
  console.log(`  Data: ${dailyData.length} days | Forecasting: ${forecastDays} days ahead`);
  console.log();
  
  const f = forecast(dailyData, forecastDays);
  
  // Historical summary
  const totalSpent = f.costs.reduce((s, v) => s + v, 0);
  console.log(`  ${C.BOLD}── Historical (${dailyData.length} days) ──${C.RESET}`);
  console.log(`    Total spent:     $${totalSpent.toFixed(2)}`);
  console.log(`    Daily average:   $${f.ci95.mean.toFixed(2)}`);
  console.log(`    Std deviation:   $${(f.ci95.stdErr * Math.sqrt(dailyData.length)).toFixed(2)}`);
  console.log(`    Trend:           ${f.trendColor}${f.trend}${C.RESET} (slope: ${f.reg.slope.toFixed(4)}/day, R²=${f.reg.r2.toFixed(3)})`);
  console.log();
  
  // Seasonal patterns
  console.log(`  ${C.BOLD}── Seasonal Patterns ──${C.RESET}`);
  console.log(`    Weekday avg:     $${f.seasonal.weekdayAvg.toFixed(2)}/day`);
  console.log(`    Weekend avg:     $${f.seasonal.weekendAvg.toFixed(2)}/day`);
  console.log(`    Pattern:         ${f.seasonal.pattern} (ratio: ${f.seasonal.ratio}x)`);
  console.log();
  
  // Projections
  console.log(`  ${C.BOLD}── Forward Projections ──${C.RESET}`);
  console.log();
  console.log(`    ${'PERIOD'.padEnd(12)} ${'EXPECTED'.padStart(12)} ${'80% CI'.padStart(20)} ${'95% CI'.padStart(20)}`);
  console.log(`    ${'─'.repeat(12)} ${'─'.repeat(12)} ${'─'.repeat(20)} ${'─'.repeat(20)}`);
  
  for (const p of f.projections) {
    const label = p.days <= 7 ? `${p.days} days` : p.days <= 30 ? `${p.days} days` : `${p.days} days`;
    const expected = `$${p.average.toFixed(0)}`;
    const ci80 = `$${p.ci80Lower.toFixed(0)}-$${p.ci80Upper.toFixed(0)}`;
    const ci95 = `$${p.ci95Lower.toFixed(0)}-$${p.ci95Upper.toFixed(0)}`;
    console.log(`    ${label.padEnd(12)} ${expected.padStart(12)} ${ci80.padStart(20)} ${ci95.padStart(20)}`);
  }
  
  // Budget runway
  if (budget) {
    const dailyRate = f.ci95.mean;
    const remaining = budget - totalSpent;
    const runwayDays = remaining > 0 ? Math.floor(remaining / dailyRate) : 0;
    const runwayDate = new Date(Date.now() + runwayDays * 86400000);
    
    console.log();
    console.log(`  ${C.BOLD}── Budget Runway ──${C.RESET}`);
    console.log(`    Budget:          $${budget}`);
    console.log(`    Spent:           $${totalSpent.toFixed(2)}`);
    console.log(`    Remaining:       $${remaining.toFixed(2)}`);
    console.log(`    Daily burn rate: $${dailyRate.toFixed(2)}/day`);
    
    if (runwayDays > 0) {
      const color = runwayDays < 7 ? C.RED : runwayDays < 30 ? C.YELLOW : C.GREEN;
      console.log(`    Runway:          ${color}${runwayDays} days (${runwayDate.toISOString().split('T')[0]})${C.RESET}`);
    } else {
      console.log(`    Runway:          ${C.RED}BUDGET EXCEEDED${C.RESET}`);
    }
  }
  
  // What-if scenarios
  console.log();
  console.log(`  ${C.BOLD}── What-If Scenarios (next 30 days) ──${C.RESET}`);
  console.log();
  
  const baseMonthly = f.ci95.mean * 30;
  const scenarios = [
    { name: 'Current trajectory', factor: 1.0, color: C.CYAN },
    { name: 'Switch to DeepSeek primary', factor: 0.06, color: C.GREEN },
    { name: 'Switch to Sonnet primary', factor: 0.75, color: C.YELLOW },
    { name: 'Add free model routing (40%)', factor: 0.60, color: C.GREEN },
    { name: 'Double usage volume', factor: 2.0, color: C.RED },
    { name: 'Add 3 team members', factor: 4.0, color: C.RED },
  ];
  
  for (const s of scenarios) {
    const projected = baseMonthly * s.factor;
    const diff = projected - baseMonthly;
    const diffStr = diff >= 0 ? `+$${diff.toFixed(0)}` : `-$${Math.abs(diff).toFixed(0)}`;
    console.log(`    ${s.color}${s.name.padEnd(35)}${C.RESET} $${projected.toFixed(0).padStart(8)}/mo  (${diffStr})`);
  }
  
  // Save predictions
  const predPath = path.join(process.env.HOME || '/root', '.openclaw', 'cost-predictions.json');
  fs.mkdirSync(path.dirname(predPath), { recursive: true });
  fs.writeFileSync(predPath, JSON.stringify({
    generated: new Date().toISOString(),
    historical: { days: dailyData.length, total: totalSpent, dailyAvg: f.ci95.mean },
    trend: f.trend,
    regression: { slope: f.reg.slope, intercept: f.reg.intercept, r2: f.reg.r2 },
    seasonal: f.seasonal,
    projections: f.projections,
    confidence: { ci80: f.ci80, ci95: f.ci95 }
  }, null, 2));
  
  console.log();
  console.log(`  ${C.DIM}Predictions saved: ${predPath}${C.RESET}`);
}

main();
