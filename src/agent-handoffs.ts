import type { MajorMarket, SolanaTokenMarket } from "./market-data";
import type { CandidateEvaluation, ValidatedCandidate, SafetyEvidence } from "./strategy";
import type { WalletWatchResult } from "./wallet-watch";

export interface AgentHandoff {
  agent: string;
  type: string;
  decision: string;
  symbol?: string | null;
  details: Record<string, unknown>;
}

export interface AgentHandoffInput {
  scanId: string;
  scannedAt: string;
  majors: MajorMarket[];
  tokens: SolanaTokenMarket[];
  safetyTokens: SolanaTokenMarket[];
  safetyEvidence: SafetyEvidence[];
  diagnostics: CandidateEvaluation[];
  approvedCandidates: ValidatedCandidate[];
  walletWatch: WalletWatchResult;
  watchlistWallets: number;
  btcHourlyChangePercent: number | null;
  marketStatus: { ok: boolean; staleSources: string[]; errors: Record<string, string | null> };
  openPositions: number;
  closedByStopLoss: number;
  openedTrade: string | null;
  paperEntryEligible: boolean;
}

type MessagePayload = Record<string, unknown>;

function handoff(
  scanId: string,
  agent: string,
  type: string,
  decision: string,
  previous: AgentHandoff | null,
  payload: MessagePayload,
  symbol: string | null = null
): AgentHandoff {
  const messageId = `${scanId}:${agent}`;
  return {
    agent,
    type,
    decision,
    symbol,
    details: {
      handoff: {
        messageId,
        from: agent,
        to: "next-stage",
        receivedMessageId: previous
          ? String((previous.details.handoff as { messageId?: string }).messageId ?? `${scanId}:${previous.agent}`)
          : null,
        receivedFrom: previous?.agent ?? "market-data-sources",
        status: "DELIVERED",
        timestamp: new Date().toISOString()
      },
      input: previous ? previous.details.output as MessagePayload : {
        source: "live-market-and-wallet-connectors",
        marketFeedHealthy: payload.marketFeedHealthy ?? null
      },
      output: payload
    }
  };
}

/**
 * Builds the auditable, sequential message chain from the real scan snapshot.
 * These are rule-engine handoffs, not independent LLM conversations.
 */
export function createAgentHandoffs(input: AgentHandoffInput): AgentHandoff[] {
  const { scanId, scannedAt } = input;
  const rows: AgentHandoff[] = [];
  const push = (
    agent: string,
    type: string,
    decision: string,
    payload: MessagePayload,
    symbol: string | null = null
  ) => {
    const previous = rows.length ? rows[rows.length - 1] : null;
    rows.push(handoff(scanId, agent, type, decision, previous, payload, symbol));
  };

  push("scanner", "MARKET_SCAN", input.marketStatus.ok ? "SCAN_COMPLETE" : "DATA_DEGRADED", {
    marketFeedHealthy: input.marketStatus.ok,
    majorMarkets: input.majors.map((market) => ({
      symbol: market.symbol, priceUsd: market.priceUsd,
      change1hPercent: market.change1hPercent, change24hPercent: market.change24hPercent
    })),
    discoveredProfiles: input.tokens.length,
    selectedSafetyCandidates: input.safetyTokens.map((token) => ({
      symbol: token.symbol, address: token.address,
      liquidityUsd: token.liquidityUsd, priceUsd: token.priceUsd
    })),
    staleSources: input.marketStatus.staleSources,
    scannedAt
  });

  push("copy-watch", "WALLET_SCAN",
    input.walletWatch.errors.length ? "SCAN_ERROR" :
      input.walletWatch.eventsFlagged > 0 ? "BUYS_FLAGGED" : "NO_ACTIVITY", {
      ...input.walletWatch,
      watchlistWallets: input.watchlistWallets,
      copyExecution: "DISABLED",
      note: input.walletWatch.eventsFlagged > 0
        ? "Observed wallet transactions were flagged for review; no automatic copy order was placed."
        : "No qualifying wallet buy was observed in this scan."
    });

  push("holder-watch", "HOLDER_CHECK",
    input.safetyEvidence.length ? "REPORTS_RECEIVED" : "NO_REPORTS", {
      reports: input.safetyEvidence.map((item) => ({
        symbol: input.safetyTokens.find((token) => token.address === item.report.address)?.symbol ?? item.report.address.slice(0, 8),
        address: item.report.address,
        top10HolderPercent: item.report.top10HolderPercent,
        stale: item.stale
      }))
    });

  push("liquidity", "LIQUIDITY_CHECK",
    input.safetyTokens.length ? "CANDIDATES_MEASURED" : "NO_ELIGIBLE_POOLS", {
      minimumLiquidityUsd: 10000,
      candidates: input.safetyTokens.map((token) => ({
        symbol: token.symbol, liquidityUsd: token.liquidityUsd,
        volume24hUsd: token.volume24hUsd,
        passes: (token.liquidityUsd ?? 0) >= 10000
      }))
    });

  push("contract-safety", "CONTRACT_CHECK",
    input.safetyEvidence.length ? "SAFETY_EVIDENCE_RECEIVED" : "WAITING_FOR_EVIDENCE", {
      reports: input.safetyEvidence.map((item) => ({
        symbol: input.safetyTokens.find((token) => token.address === item.report.address)?.symbol ?? item.report.address.slice(0, 8),
        mintAuthorityRevoked: item.report.mintAuthorityRevoked,
        freezeAuthorityRevoked: item.report.freezeAuthorityRevoked,
        metadataMutable: item.report.metadataMutable,
        rugged: item.report.rugged,
        riskScoreNormalized: item.report.riskScoreNormalized,
        stale: item.stale
      }))
    });

  push("chief-market", "MACRO_CHECK",
    input.btcHourlyChangePercent === null ? "WAITING_FOR_BTC" :
      input.btcHourlyChangePercent <= -2.5 ? "RISK_OFF" : "NORMAL", {
      btcHourlyChangePercent: input.btcHourlyChangePercent,
      riskOffTriggerPercent: -2.5,
      sizingMultiplier: input.btcHourlyChangePercent !== null && input.btcHourlyChangePercent <= -2.5 ? 0.5 : 1
    });

  push("trend", "TREND_CHECK",
    input.diagnostics.some((item) => item.token.change1hPercent !== null && item.token.change5mPercent !== null)
      ? "MOMENTUM_MEASURED" : "WAITING_FOR_MOMENTUM", {
      candidates: input.diagnostics.map((item) => ({
        symbol: item.token.symbol,
        change1hPercent: item.token.change1hPercent,
        change5mPercent: item.token.change5mPercent,
        trendPass: item.token.change1hPercent !== null && item.token.change5mPercent !== null
          ? item.token.change1hPercent > 0 && item.token.change5mPercent > 0
          : null
      }))
    });

  push("validator", "SIGNAL_VALIDATION",
    input.approvedCandidates.length ? "SIGNALS_APPROVED" : "NO_SIGNAL_PASSED", {
      evaluated: input.diagnostics.length,
      approved: input.approvedCandidates.length,
      finalAuthority: "DETERMINISTIC_RISK_VALIDATOR",
      candidates: input.diagnostics.map((item) => ({
        symbol: item.token.symbol,
        address: item.token.address,
        approved: item.validation.approved,
        reasons: item.validation.reasons,
        missingEvidence: item.validation.missingEvidence
      }))
    });

  push("sizer", "POSITION_SIZING",
    input.approvedCandidates.length ? "SIZES_CALCULATED" : "NO_APPROVED_SIGNAL", {
      sizes: input.approvedCandidates.map((item) => ({
        symbol: item.token.symbol,
        positionPercent: item.positionPercent,
        liquidityUsd: item.token.liquidityUsd,
        marketCapUsd: item.token.marketCapUsd
      })),
      standardPercent: 5,
      strongPercent: 8,
      aggressiveTierEnabled: false,
      maximumMarketCapPercent: 3
    });

  push("stop-loss", "POSITION_MONITOR",
    input.closedByStopLoss ? "STOP_LOSS_EXECUTED" :
      input.openPositions > 0 ? "POSITIONS_CHECKED" : "NO_OPEN_POSITIONS", {
      openPositionsAfterScan: input.openPositions,
      closedByStopLoss: input.closedByStopLoss,
      priceSources: "fresh market prices only; missing or stale prices do not trigger exits"
    });

  push("paper-execution", "PAPER_EXECUTION",
    input.openedTrade ? "PAPER_BUY_FILLED" :
      input.approvedCandidates.length ? "NO_ORDER_PLACED" : "ENTRY_BLOCKED", {
      openedTrade: input.openedTrade,
      approvedCandidates: input.approvedCandidates.length,
      entryEligible: input.paperEntryEligible,
      paperTradingOnly: true,
      realMoneyExecution: "NOT_IMPLEMENTED",
      reason: input.openedTrade
        ? "A validated paper order was recorded."
        : input.approvedCandidates.length
          ? "No new paper order was placed after capacity and duplicate-position checks."
          : "No candidate passed validation; no order was fabricated."
    });

  push("reporting", "SCAN_REPORT", "SCAN_RECORDED", {
    scanId,
    scannedAt,
    paperTradingOnly: true,
    closedByStopLoss: input.closedByStopLoss,
    openedTrade: input.openedTrade,
    approvedCandidates: input.approvedCandidates.length,
    openPositions: input.openPositions,
    handoffsCompleted: rows.length + 1
  });

  return rows;
}
