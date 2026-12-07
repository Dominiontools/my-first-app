import { RISK_RULES } from "./risk-engine";

export interface PaperPortfolio {
  id: number;
  starting_balance: number;
  cash_balance: number;
  updated_at: string;
}

export interface PaperTrade {
  id: string;
  symbol: string;
  chain: string;
  token_address: string | null;
  side: "BUY" | "SELL";
  quantity: number;
  entry_price: number;
  exit_price: number | null;
  fees_usd: number;
  slippage_usd: number;
  status: "OPEN" | "CLOSED" | "REJECTED";
  strategy_reason: string | null;
  created_at: string;
  closed_at: string | null;
}

export interface EntryChecks {
  marketDataFresh: boolean;
  liquidityPass: boolean;
  holderDistributionPass: boolean;
  contractSafetyPass: boolean;
  macroRiskPass: boolean;
  trendPass: boolean;
  rugCheckPass: boolean;
}

export interface PaperBuyInput {
  symbol: string;
  chain: string;
  tokenAddress: string;
  priceUsd: number;
  positionPercent: 2.5 | 4 | 5 | 8;
  marketCapUsd: number;
  strategyReason: string;
  checks: EntryChecks;
}

const PAPER_FEE_RATE = 0.001; // 0.10% simulation assumption, not an exchange quote.
const PAPER_SLIPPAGE_RATE = 0.002; // 0.20% simulation assumption, not a live order-book estimate.

function assertPaperOnly() {
  // This module intentionally contains no wallet, signing, exchange-order or real-funds code.
}

export async function readPortfolio(db: D1Database): Promise<PaperPortfolio> {
  const row = await db.prepare(
    "SELECT id, starting_balance, cash_balance, updated_at FROM paper_portfolio WHERE id = 1"
  ).first<PaperPortfolio>();
  if (!row) throw new Error("Paper portfolio has not been initialized.");
  return row;
}

export async function readPaperTrades(db: D1Database, limit = 100): Promise<PaperTrade[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 250);
  const result = await db.prepare(
    "SELECT id, symbol, chain, token_address, side, quantity, entry_price, exit_price, fees_usd, slippage_usd, status, strategy_reason, created_at, closed_at FROM paper_trades ORDER BY created_at DESC LIMIT ?"
  ).bind(safeLimit).all<PaperTrade>();
  return result.results ?? [];
}

export async function createPaperBuy(
  db: D1Database,
  input: PaperBuyInput
): Promise<{ trade: PaperTrade; portfolio: PaperPortfolio }> {
  assertPaperOnly();
  const failedChecks = Object.entries(input.checks)
    .filter(([, passed]) => passed !== true)
    .map(([name]) => name);
  if (failedChecks.length) {
    throw new Error(`Signal rejected by validator: ${failedChecks.join(", ")}`);
  }
  if (![2.5, 4, 5, 8].includes(input.positionPercent)) {
    throw new Error("Only the 2.5%, 4%, 5% and 8% paper sizing tiers are enabled. The 40% tier is disabled.");
  }
  if (!Number.isFinite(input.marketCapUsd) || input.marketCapUsd <= 0) {
    throw new Error("A valid token market cap is required to enforce the 3% position cap.");
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input.tokenAddress)) {
    throw new Error("A valid Solana mint address is required for a paper token position.");
  }
  if (!Number.isFinite(input.priceUsd) || input.priceUsd <= 0) {
    throw new Error("A valid positive market price is required.");
  }
  const symbol = input.symbol.trim().toUpperCase();
  const chain = input.chain.trim().toLowerCase();
  if (!symbol || chain !== "solana") throw new Error("A Solana token symbol and chain are required.");

  const existing = await db.prepare(
    "SELECT id FROM paper_trades WHERE token_address = ? AND status = 'OPEN' LIMIT 1"
  ).bind(input.tokenAddress).first<{ id: string }>();
  if (existing) throw new Error("An open paper position already exists for this token.");

  const portfolio = await readPortfolio(db);
  const cashBasedBudget = portfolio.cash_balance * input.positionPercent / 100;
  const marketCapBudget = input.marketCapUsd * RISK_RULES.maximumPositionMarketCapPercent / 100;
  const budget = Math.min(cashBasedBudget, marketCapBudget);
  const fillPrice = input.priceUsd * (1 + PAPER_SLIPPAGE_RATE);
  const quantity = budget / (fillPrice * (1 + PAPER_FEE_RATE));
  const fee = quantity * fillPrice * PAPER_FEE_RATE;
  const slippage = quantity * (fillPrice - input.priceUsd);
  const totalCost = quantity * fillPrice + fee;
  if (quantity <= 0 || totalCost > portfolio.cash_balance) {
    throw new Error("Insufficient paper cash for this simulated order.");
  }

  const trade: PaperTrade = {
    id: crypto.randomUUID(),
    symbol,
    chain,
    token_address: input.tokenAddress,
    side: "BUY",
    quantity,
    entry_price: fillPrice,
    exit_price: null,
    fees_usd: fee,
    slippage_usd: slippage,
    status: "OPEN",
    strategy_reason: input.strategyReason.slice(0, 500),
    created_at: new Date().toISOString(),
    closed_at: null
  };
  const nextCash = portfolio.cash_balance - totalCost;

  await db.batch([
    db.prepare(
      "INSERT INTO paper_trades (id, symbol, chain, token_address, side, quantity, entry_price, fees_usd, slippage_usd, status, strategy_reason) VALUES (?, ?, ?, ?, 'BUY', ?, ?, ?, ?, 'OPEN', ?)"
    ).bind(trade.id, symbol, chain, input.tokenAddress, quantity, fillPrice, fee, slippage, trade.strategy_reason),
    db.prepare(
      "UPDATE paper_portfolio SET cash_balance = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1"
    ).bind(nextCash),
    db.prepare(
      "INSERT INTO agent_events (agent_id, event_type, symbol, decision, details_json) VALUES ('paper-execution', 'PAPER_BUY', ?, 'ACCEPTED', ?)"
    ).bind(symbol, JSON.stringify({ tradeId: trade.id, tokenAddress: input.tokenAddress, positionPercent: input.positionPercent, feeRate: PAPER_FEE_RATE, slippageRate: PAPER_SLIPPAGE_RATE }))
  ]);

  return { trade, portfolio: await readPortfolio(db) };
}

export async function closePaperTrade(
  db: D1Database,
  tradeId: string,
  marketExitPriceUsd: number,
  exitMetadata: {
    reason: string;
    stopLossPercent?: number;
    priceSource?: string;
  } = { reason: "UNSPECIFIED" }
): Promise<{ trade: PaperTrade; portfolio: PaperPortfolio; realizedPnlUsd: number }> {
  assertPaperOnly();
  if (!Number.isFinite(marketExitPriceUsd) || marketExitPriceUsd <= 0) {
    throw new Error("A valid positive exit price is required.");
  }
  const trade = await db.prepare(
    "SELECT id, symbol, chain, token_address, side, quantity, entry_price, exit_price, fees_usd, slippage_usd, status, strategy_reason, created_at, closed_at FROM paper_trades WHERE id = ?"
  ).bind(tradeId).first<PaperTrade>();
  if (!trade || trade.status !== "OPEN" || trade.side !== "BUY") {
    throw new Error("Open paper trade was not found.");
  }

  const fillPrice = marketExitPriceUsd * (1 - PAPER_SLIPPAGE_RATE);
  const grossProceeds = trade.quantity * fillPrice;
  const exitFee = grossProceeds * PAPER_FEE_RATE;
  const proceeds = grossProceeds - exitFee;
  const originalCost = trade.quantity * trade.entry_price + trade.fees_usd;
  const realizedPnlUsd = proceeds - originalCost;
  const addedSlippage = trade.quantity * (marketExitPriceUsd - fillPrice);
  const portfolio = await readPortfolio(db);

  await db.batch([
    db.prepare(
      "UPDATE paper_trades SET exit_price = ?, fees_usd = fees_usd + ?, slippage_usd = slippage_usd + ?, status = 'CLOSED', closed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'OPEN'"
    ).bind(fillPrice, exitFee, addedSlippage, tradeId),
    db.prepare(
      "UPDATE paper_portfolio SET cash_balance = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1"
    ).bind(portfolio.cash_balance + proceeds),
    db.prepare(
      "INSERT INTO agent_events (agent_id, event_type, symbol, decision, details_json) VALUES ('paper-execution', 'PAPER_SELL', ?, 'CLOSED', ?)"
    ).bind(trade.symbol, JSON.stringify({
      tradeId,
      reason: exitMetadata.reason,
      marketExitPriceUsd,
      simulatedFillPriceUsd: fillPrice,
      entryPriceUsd: trade.entry_price,
      returnPercentBeforeExitCosts: ((marketExitPriceUsd / trade.entry_price) - 1) * 100,
      stopLossPercent: exitMetadata.stopLossPercent ?? null,
      priceSource: exitMetadata.priceSource ?? null,
      realizedPnlUsd,
      exitFee,
      feeRate: PAPER_FEE_RATE,
      slippageRate: PAPER_SLIPPAGE_RATE
    }))
  ]);

  const updated = await db.prepare(
    "SELECT id, symbol, chain, token_address, side, quantity, entry_price, exit_price, fees_usd, slippage_usd, status, strategy_reason, created_at, closed_at FROM paper_trades WHERE id = ?"
  ).bind(tradeId).first<PaperTrade>();
  if (!updated) throw new Error("Closed paper trade could not be reloaded.");
  return { trade: updated, portfolio: await readPortfolio(db), realizedPnlUsd };
}

export function stopLossTriggered(entryPrice: number, currentPrice: number, stopLossPercent = 20): boolean {
  if (![entryPrice, currentPrice, stopLossPercent].every(Number.isFinite)) return false;
  if (entryPrice <= 0 || currentPrice <= 0 || stopLossPercent <= 0 || stopLossPercent >= 100) return false;
  return currentPrice <= entryPrice * (1 - stopLossPercent / 100);
      }
