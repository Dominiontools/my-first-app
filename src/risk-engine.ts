export interface RiskRuleSet {
  paperTradingOnly: true;
  trackedWalletMinimumBuyUsd: number;
  standardPositionPercent: number;
  strongSignalPositionPercent: number;
  aggressivePositionPercent: number;
  aggressivePositionEnabled: false;
  stopLossPercent: number;
  btcHourlyDropTriggerPercent: number;
  minimumLiquidityUsd: number;
  maximumTop10HolderPercent: number;
  maximumRugCheckScoreNormalized: number;
  maximumMarketCapUsd: number | null;
  maximumOpenPaperPositions: number;
  maximumNewPaperTradesPerScan: number;
}

export const RISK_RULES: RiskRuleSet = {
  paperTradingOnly: true,
  trackedWalletMinimumBuyUsd: 100,
  standardPositionPercent: 5,
  strongSignalPositionPercent: 8,
  aggressivePositionPercent: 40,
  aggressivePositionEnabled: false,
  stopLossPercent: 20,
  btcHourlyDropTriggerPercent: 2.5,
  // Conservative paper-only starting filters; adjustable after testing.
  minimumLiquidityUsd: 10000,
  maximumTop10HolderPercent: 25,
  maximumRugCheckScoreNormalized: 40,
  maximumMarketCapUsd: null,
  maximumOpenPaperPositions: 3,
  maximumNewPaperTradesPerScan: 1
};

export interface EntryRiskInput {
  priceUsd: number | null;
  liquidityUsd: number | null;
  marketCapUsd: number | null;
  top10HolderPercent: number | null;
  mintAuthorityRevoked: boolean | null;
  freezeAuthorityRevoked: boolean | null;
  metadataMutable: boolean | null;
  rugCheckScoreNormalized: number | null;
  rugged: boolean | null;
  btcHourlyChangePercent: number | null;
  trendPass: boolean | null;
  marketDataFresh: boolean;
}

export interface EntryRiskResult {
  approved: boolean;
  positionTiersAllowed: number[];
  reasons: string[];
  missingEvidence: string[];
}

export function validatePaperEntry(input: EntryRiskInput): EntryRiskResult {
  const reasons: string[] = [];
  const missingEvidence: string[] = [];

  if (!input.marketDataFresh) reasons.push("Market data is stale.");
  if (input.priceUsd === null || !Number.isFinite(input.priceUsd) || input.priceUsd &lt;= 0) {
    missingEvidence.push("A valid current token price is required.");
  }

  if (input.liquidityUsd === null) {
    missingEvidence.push("Token liquidity data is unavailable.");
  } else if (input.liquidityUsd &lt; RISK_RULES.minimumLiquidityUsd) {
    reasons.push("Token liquidity is below the $10,000 paper-entry minimum.");
  }

  if (input.top10HolderPercent === null) {
    missingEvidence.push("Holder distribution data is unavailable.");
  } else if (input.top10HolderPercent &gt; RISK_RULES.maximumTop10HolderPercent) {
    reasons.push("Top-10 holder concentration exceeds the 25% paper-entry maximum.");
  }

  if (input.mintAuthorityRevoked !== true) {
    if (input.mintAuthorityRevoked === null) missingEvidence.push("Mint-authority status is unavailable.");
    else reasons.push("Mint authority has not been revoked.");
  }
  if (input.freezeAuthorityRevoked !== true) {
    if (input.freezeAuthorityRevoked === null) missingEvidence.push("Freeze-authority status is unavailable.");
    else reasons.push("Freeze authority has not been revoked.");
  }

  if (input.metadataMutable !== false) {
    if (input.metadataMutable === null) missingEvidence.push("Metadata mutability status is unavailable.");
    else reasons.push("Token metadata remains mutable.");
  }

  if (input.rugged !== false) {
    if (input.rugged === null) missingEvidence.push("RugCheck rugged-status evidence is unavailable.");
    else reasons.push("RugCheck reports this token as rugged.");
  }

  if (input.rugCheckScoreNormalized === null) {
    missingEvidence.push("A normalized RugCheck score is unavailable.");
  } else if (input.rugCheckScoreNormalized &gt; RISK_RULES.maximumRugCheckScoreNormalized) {
    reasons.push("RugCheck score exceeds the maximum accepted paper-entry risk score.");
  }

  if (RISK_RULES.maximumMarketCapUsd !== null) {
    if (input.marketCapUsd === null) missingEvidence.push("Market-cap data is unavailable.");
    else if (input.marketCapUsd &gt; RISK_RULES.maximumMarketCapUsd) {
      reasons.push("Market cap exceeds the configured maximum.");
    }
  }

  if (input.btcHourlyChangePercent === null) {
    missingEvidence.push("BTC one-hour change is unavailable.");
  } else if (input.btcHourlyChangePercent &lt;= -RISK_RULES.btcHourlyDropTriggerPercent) {
    reasons.push("BTC has crossed the hourly risk-off threshold.");
  }

  if (input.trendPass === null) missingEvidence.push("Trend confirmation is unavailable.");
  else if (!input.trendPass) reasons.push("Trend confirmation failed.");

  const approved = reasons.length === 0 &amp;&amp; missingEvidence.length === 0;
  return {
    approved,
    positionTiersAllowed: approved
      ? [RISK_RULES.standardPositionPercent, RISK_RULES.strongSignalPositionPercent]
      : [],
    reasons,
    missingEvidence
  };
                                                     }
