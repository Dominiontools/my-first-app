import type { MajorMarket, SolanaTokenMarket, SolanaTokenSafety } from "./market-data";
export type RuntimeAgentStatus = "ready" | "waiting_for_data" | "blocked" | "disabled";
export interface RuntimeAgent {
  id: string;
  name: string;
  status: RuntimeAgentStatus;
  summary: string;
  metrics?: Record<string, number | string | boolean | null>;
}
export interface AgentRuntimeInput {
  majors: MajorMarket[];
  solana: SolanaTokenMarket[];
  marketDataStale: boolean;
  databaseConfigured: boolean;
  walletWatchlistCount: number;
  walletWatchFeedHealthy: boolean;
  openPaperPositions: number;
  safetyChecks?: SolanaTokenSafety[];
  approvedCandidatesCount: number;
  paperEntriesPaused?: boolean;
}
export function evaluateAgents(input: AgentRuntimeInput): {
  agents: RuntimeAgent[];
  paperEntryGate: "OPEN" | "CLOSED";
  reasons: string[];
} {
  const validPrices = input.solana.filter((token) =>
    token.priceUsd !== null && token.priceUsd > 0
  ).length;
  const liquidityMeasured = input.solana.filter((token) =>
    token.liquidityUsd !== null
  ).length;
  const safetyChecks = input.safetyChecks ?? [];
  const holderChecksAvailable = safetyChecks.filter((item) => item.top10HolderPercent !== null).length;
  const authorityChecksAvailable = safetyChecks.filter((item) =>
    item.mintAuthorityRevoked !== null && item.freezeAuthorityRevoked !== null
  ).length;
  const btc = input.majors.find((market) => market.symbol === "BTC");
  const reasons: string[] = [];
  if (!input.databaseConfigured) {
    reasons.push("The D1 database is not configured; paper orders cannot be recorded.");
  }
  if (input.paperEntriesPaused) {
    reasons.push("New paper entries are temporarily paused while the losing-trade history and open positions are audited.");
  }
  if (input.approvedCandidatesCount === 0) {
    reasons.push("No Solana candidate currently passes every configured paper-entry check.");
  }
  if (input.openPaperPositions >= 3) {
    reasons.push("The maximum of three open paper positions has been reached.");
  }
  if (input.approvedCandidatesCount > 0 && safetyChecks.length === 0) {
    reasons.push("Safety evidence is not yet available for the approved candidate.");
  }
  const agents: RuntimeAgent[] = [
    {
      id: "scanner",
      name: "Scanner Agent",
      status: !input.marketDataStale && validPrices > 0 ? "ready" : "waiting_for_data",
      summary: input.marketDataStale
        ? "Market data is stale; new candidates must not be acted on."
        : `Scanning ${input.solana.length} Solana token profiles; ${validPrices} have a usable price.`,
      metrics: { candidates: input.solana.length, validPrices }
    },
    {
      id: "copy-watch",
      name: "Copy Activity Agent",
      status: input.walletWatchlistCount > 0 && input.walletWatchFeedHealthy ? "ready" : "waiting_for_data",
      summary: input.walletWatchlistCount === 0
        ? "Waiting for a public Solana wallet watchlist. Observed buys of $100 or more will be flagged for review, never copied automatically."
        : input.walletWatchFeedHealthy
          ? `Monitoring ${input.walletWatchlistCount} public Solana wallet(s); buys of $100 or more are flagged for review, never copied automatically.`
          : `A watchlist of ${input.walletWatchlistCount} wallet(s) exists, but the public RPC feed is not yet confirmed healthy.`
    },
    {
      id: "holder-watch",
      name: "Holder Watch Agent",
      status: holderChecksAvailable > 0 ? "ready" : "waiting_for_data",
      summary: holderChecksAvailable > 0
        ? `RugCheck holder concentration data is available for ${holderChecksAvailable} token(s); entries above the configured 25% top-10 threshold are rejected.`
        : "Waiting for RugCheck holder concentration reports.",
      metrics: { tokensWithHolderReports: holderChecksAvailable }
    },
    {
      id: "liquidity",
      name: "Liquidity Agent",
      status: liquidityMeasured > 0 ? "ready" : "waiting_for_data",
      summary: liquidityMeasured > 0
        ? `Liquidity data is available for ${liquidityMeasured} token(s); entries below the configured $10,000 minimum are rejected.`
        : "Waiting for liquidity measurements; the $10,000 minimum remains enforced.",
      metrics: { tokensWithLiquidityData: liquidityMeasured }
    },
    {
      id: "contract-safety",
      name: "Contract Safety Agent",
      status: authorityChecksAvailable > 0 ? "ready" : "waiting_for_data",
      summary: authorityChecksAvailable > 0
        ? `RugCheck authority reports are available for ${authorityChecksAvailable} token(s). A report is evidence, not a safety guarantee.`
        : "Waiting for RugCheck mint and freeze authority reports.",
      metrics: { tokensWithAuthorityReports: authorityChecksAvailable }
    },
    {
      id: "sizer",
      name: "Position Sizer Agent",
      status: "ready",
      summary: "Paper sizing uses 5% standard or 8% strong momentum; the Chief halves either tier when BTC drops 2.5% or more in one hour. New entries are blocked above 50% one-hour or 15% five-minute token momentum to reduce chasing spikes. Each order is capped at 3% of token market cap; the 40% tier stays disabled.",
      metrics: { standardPercent: 5, strongSignalPercent: 8, btcRiskOffMultiplier: 0.5, maximumPositionMarketCapPercent: 3, maximumOneHourMomentumPercent: 50, maximumFiveMinuteMomentumPercent: 15, aggressiveTierEnabled: false }
    },
    {
      id: "stop-loss",
      name: "Exit Monitor Agent",
      status: "ready",
      summary: input.openPaperPositions > 0
        ? "Paper positions are available for stop-loss monitoring."
        : "Ready; there are no open paper positions yet.",
      metrics: { openPaperPositions: input.openPaperPositions, demonstratedStopLossPercent: 20 }
    },
    {
      id: "chief-market",
      name: "Chief Market Agent",
      status: btc?.change1hPercent !== null && btc?.change1hPercent !== undefined ? "ready" : "waiting_for_data",
      summary: btc?.change1hPercent === null || btc?.change1hPercent === undefined
        ? "Waiting for BTC one-hour change data."
        : btc.change1hPercent <= -2.5
          ? `Risk-off: BTC is down ${btc.change1hPercent.toFixed(2)}% over one hour; paper position sizes are halved.`
          : `BTC one-hour change is ${btc.change1hPercent.toFixed(2)}%; normal paper sizing applies.`,
      metrics: { btcChange1hPercent: btc?.change1hPercent ?? null, riskOffTriggerPercent: -2.5 }
    },
    {
      id: "trend",
      name: "Trend Agent",
      status: input.solana.some((token) => token.change1hPercent !== null && token.change5mPercent !== null)
        ? "ready" : "waiting_for_data",
      summary: input.solana.some((token) => token.change1hPercent !== null && token.change5mPercent !== null)
        ? "Short-interval 1h and 5m momentum data is available for candidate tokens."
        : "Waiting for short-interval momentum data."
    },
    {
      id: "validator",
      name: "Signal Validator Agent",
      status: input.approvedCandidatesCount > 0 ? "ready" : "blocked",
      summary: input.approvedCandidatesCount > 0
        ? `${input.approvedCandidatesCount} candidate(s) passed the deterministic paper-entry validator.`
        : "No candidate passed all configured freshness, liquidity, holder, authority, RugCheck, BTC-risk and trend checks."
    },
    {
      id: "paper-execution",
      name: "Paper Execution Agent",
      status: !input.databaseConfigured
        ? "waiting_for_data"
        : input.paperEntriesPaused
          ? "blocked"
          : input.openPaperPositions >= 3
          ? "blocked"
          : input.approvedCandidatesCount > 0
            ? "ready"
            : "waiting_for_data",
      summary: !input.databaseConfigured
        ? "Waiting for the D1 database. Real-money execution is not implemented."
        : input.paperEntriesPaused
          ? "New paper entries are paused while the losing-trade history and open positions are audited. Existing positions remain monitored."
          : input.openPaperPositions >= 3
            ? "Paper execution is blocked because the three-position limit is full."
          : input.approvedCandidatesCount > 0
            ? "Paper simulator is ready for validated simulated entries only. Real-money execution is not implemented."
            : "Waiting for a fully validated candidate. Real-money execution is not implemented."
    },
    {
      id: "reporting",
      name: "Reporting Agent",
      status: input.databaseConfigured ? "ready" : "waiting_for_data",
      summary: input.databaseConfigured
        ? "D1 is connected for portfolio, trade and agent-event records."
        : "Waiting for the D1 database binding."
    }
  ];
  if (input.marketDataStale) reasons.unshift("One or more market-data sources are stale.");
  return {
    agents,
    paperEntryGate: input.databaseConfigured && !input.paperEntriesPaused && input.approvedCandidatesCount > 0 &&
      !input.marketDataStale && input.openPaperPositions < 3 ? "OPEN" : "CLOSED",
    reasons
  };
      }
