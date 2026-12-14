# Ignition Ladder — Pump.fun 6H Paper Sprint (Dec 14)

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/hioraeriska/pump-bryanphan-dec14-v1/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/hioraeriska/pump-bryanphan-dec14-v1/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

Deterministic paper-trading bot for make.fun's `pumpfun-replay` harness
(`agent-fun/replay/v2`), ranked by net PnL on a fresh 6-hour final window.
Paper money only; no real funds are traded.

## Strategy

- **Ignition probe:** a 0.03 SOL ticket on newborn coins (age at most
  3 slots) whose real reserve is already 5–15 SOL with at least 12 SOL of
  net inflow over the last 200 slots and at least 85% buy share.
- **Guardrail pacer:** 0.02 SOL tickets on young coins with positive net
  flow until 26 distinct coins have been traded (guardrail: 20).
- **Winner-only ladder:** adds only into held coins already trading at
  1.2x–8x average cost, at most one add per mint every 4 slots, sized to
  95% of the per-reply reserve cap, per-mint commitment capped at 9 SOL.
- **Mechanical exits:** sell all near graduation (real reserve at least
  70 SOL), hard stop below 0.6x average cost, trailing exit keeping 55%
  of the peak ratio once 1.7x is reached, flow-reversal exit, and a
  stale-position exit after 5000 slots without a trade.

The bot is a pure function of the batch stream: no clock, no randomness,
no network, no environment reads. Two executions produce byte-identical
action logs.

## Layout

- `main.ts` — the bot (entrypoint at the repository root).
- `vendor/makefun-bot.ts` — the kit's TypeScript SDK shim, unmodified.
