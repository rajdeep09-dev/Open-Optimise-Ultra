---
name: cost-optimizer-ultra
version: 7.0.0-ultra
description: "The $10,000 tool for $2,500. ML cost prediction, A/B model testing, fleet management, policy governance, smart session compaction — plus everything from Free and Pro. Manages 1-5 instances. Reduces costs by 70-97%."
tags:
  - cost
  - optimization
  - enterprise
  - fleet
  - prediction
  - governance
  - ab-testing
---

# Cost Optimizer Ultra — Enterprise Edition

> Worth $10,000. Selling for $2,500. Pays for itself in 8 days.

## Ultra-Exclusive Engine (5 scripts)

All paths relative to this skill directory.

### Prediction & Intelligence
- `engine/cost-predictor.js [--days=N] [--forecast=N] [--budget=N]` — ML forecasting with confidence intervals, seasonal patterns, budget runway, what-if scenarios
- `engine/smart-compactor.js [--threshold=N]` — Session lifecycle optimizer: context growth tracking, cache efficiency, reset savings calculator
- `engine/ab-tester.js <prompt> [--models=a,b,c] [--save]` — Same prompt → multiple models. Ranks by quality-per-dollar.

### Fleet & Governance
- `engine/fleet-controller.js [--status] [--budget] [--failover]` — Multi-instance management: fleet status, cross-instance budgets, auto-failover, rolling updates
- `engine/policy-engine.js [--init] [--list] [--check]` — 10 governance rules: time-based, budget caps, task routing, emergency kill switch, audit trail

## Pro Scripts (9 scripts)
- `scripts/auto-router.js` — AI request classifier + model router
- `scripts/budget-enforcer.js` — Hard spending limits + auto-downgrade
- `scripts/anomaly-detector.js` — Z-score spike detection
- `scripts/roi-calculator.js` — Prove savings, payback period
- `scripts/session-optimizer.js` — Per-session cost caps
- `scripts/team-manager.js` — Multi-user budgets + invoices
- `scripts/api-server.js` — REST API (12 endpoints)
- `scripts/dashboard-gen.js` — Generate live dashboard
- `scripts/scheduled-report.js` — Discord/Slack/HTML reports

## Free Scripts (29 scripts)
All scripts from the free edition included. See GUIDE.md for full reference.

## Agent Behavior

When costs are mentioned, run in this order:
1. `cost-audit.sh` → current state
2. `cost-predictor.js` → where it's heading
3. `policy-engine.js --check` → what rules apply
4. `budget-enforcer.js` → are we within limits
5. `anomaly-detector.js` → anything unusual
6. `roi-calculator.js` → prove the savings
