export const PAPER_ENTRIES_PAUSED = true;

export type AgentStatus = "ready" | "waiting_for_data" | "disabled";

export interface AgentDefinition {
  id: string;
  name: string;
  responsibility: string;
  mode: "rules" | "ai_assisted";
  status: AgentStatus;
}

export const AGENTS: AgentDefinition[] = [
  { id: "scanner", name: "Scanner Agent", responsibility: "Find candidate markets and tokens from approved public market-data feeds.", mode: "rules", status: "waiting_for_data" },
  { id: "copy-watch", name: "Copy Activity Agent", responsibility: "Observe public wallet activity; flag buys meeting the $100 threshold for review, never blindly copy.", mode: "rules", status: "waiting_for_data" },
  { id: "holder-watch", name: "Holder Watch Agent", responsibility: "Evaluate holder concentration and distribution warnings.", mode: "rules", status: "waiting_for_data" },
  { id: "liquidity", name: "Liquidity Agent", responsibility: "Check liquidity depth, volume and estimated slippage.", mode: "rules", status: "waiting_for_data" },
  { id: "contract-safety", name: "Contract Safety Agent", responsibility: "Check token permissions and known risk signals; never claim a token is guaranteed safe.", mode: "rules", status: "waiting_for_data" },
  { id: "sizer", name: "Position Sizer Agent", responsibility: "Calculate paper position sizes under configurable strategy limits.", mode: "rules", status: "ready" },
  { id: "stop-loss", name: "Exit Monitor Agent", responsibility: "Monitor simulated positions against configured stop and take-profit rules.", mode: "rules", status: "ready" },
  { id: "chief-market", name: "Chief Market Agent", responsibility: "Apply broad-market risk controls, including the demonstrated BTC 2.5% hourly-drop trigger.", mode: "rules", status: "waiting_for_data" },
  { id: "trend", name: "Trend Agent", responsibility: "Measure trend and momentum from market candles.", mode: "rules", status: "waiting_for_data" },
  { id: "validator", name: "Signal Validator Agent", responsibility: "Require all mandatory checks before a paper order can be accepted.", mode: "rules", status: "ready" },
  { id: "paper-execution", name: "Paper Execution Agent", responsibility: "Simulate orders, fees, slippage and fills; real-money execution is not implemented.", mode: "rules", status: "ready" },
  { id: "reporting", name: "Reporting Agent", responsibility: "Record decisions and produce portfolio and agent-performance summaries.", mode: "rules", status: "ready" }
];

export const STRATEGY_DEFAULTS = {
  trackedWalletMinimumBuyUsd: 100,
  standardPositionPercent: 5,
  strongSignalPositionPercent: 8,
  aggressivePositionPercent: 40,
  aggressivePositionEnabled: false,
  demonstratedStopLossPercent: 20,
  btcHourlyDropTriggerPercent: 2.5,
  paperTradingOnly: true,
  minimumLiquidityUsd: 10000,
  maximumTop10HolderPercent: 25,
  maximumRugCheckScoreNormalized: 40,
  maximumPositionMarketCapPercent: 3,
  maximumOpenPaperPositions: 3,
  maximumNewPaperTradesPerScan: 1,
  maximumOneHourMomentumPercent: 50,
  maximumFiveMinuteMomentumPercent: 15,
  marketCapRestrictionUsd: null as number | null
};
