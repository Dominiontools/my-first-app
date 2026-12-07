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
  maximumPositionMarketCapPercent: number;
  maximumOpenPaperPositions: number;
  maximumNewPaperTradesPerScan: number;
  maximumOneHourMomentumPercent: number;
  maximumFiveMinuteMomentumPercent: number;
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
  minimumLiquidityUsd: 10000,
  maximumTop10HolderPercent: 25,
  maximumRugCheckScoreNormalized: 40,
  maximumMarketCapUsd: null,
  maximumPositionMarketCapPercent: 3,
  maximumOpenPaperPositions: 3,
  maximumNewPaperTradesPerScan: 1,
  // Avoid buying after an extreme short-term price spike. These are paper-test guardrails.
  maximumOneHourMomentumPercent: 50,
  maximumFiveMinuteMomentumPercent: 15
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
  oneHourMomentumPercent: number | null;
  fiveMinuteMomentumPercent: number | null;
  trendPass: boolean | null;
  marketDataFresh: boolean;
  safetyDataFresh?: boolean | null;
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
  if (input.safetyDataFresh === false) reasons.push("Token safety report is stale.");
  else if (input.safetyDataFresh === null) missingEvidence.push("A current token safety report is unavailable.");
  if (input.priceUsd === null || !Number.isFinite(input.priceUsd) || input.priceUsd <= 0) {
    missingEvidence.push("A valid current token price is required.");
  }

  if (input.liquidityUsd === null) {
    missingEvidence.push("Token liquidity data is unavailable.");
  } else if (input.liquidityUsd < RISK_RULES.minimumLiquidityUsd) {
    reasons.push("Token liquidity is below the $10,000 paper-entry minimum.");
  }

  if (input.top10HolderPercent === null) {
    missingEvidence.push("Holder distribution data is unavailable.");
  } else if (input.top10HolderPercent > RISK_RULES.maximumTop10HolderPercent) {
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
  } else if (input.rugCheckScoreNormalized > RISK_RULES.maximumRugCheckScoreNormalized) {
    reasons.push("RugCheck score exceeds the maximum accepted paper-entry risk score.");
  }

  if (input.marketCapUsd === null || !Number.isFinite(input.marketCapUsd) || input.marketCapUsd <= 0) {
    missingEvidence.push("A positive token market cap is required to enforce the 3% position cap.");
  }

  if (RISK_RULES.maximumMarketCapUsd !== null) {
    if (input.marketCapUsd === null) missingEvidence.push("Market-cap data is unavailable.");
    else if (input.marketCapUsd > RISK_RULES.maximumMarketCapUsd) {
      reasons.push("Market cap exceeds the configured maximum.");
    }
  }

  if (input.btcHourlyChangePercent === null) {
    missingEvidence.push("BTC one-hour change is unavailable.");
  }

  if (input.oneHourMomentumPercent === null || !Number.isFinite(input.oneHourMomentumPercent)) {
    missingEvidence.push("Token one-hour momentum data is unavailable.");
  } else if (input.oneHourMomentumPercent > RISK_RULES.maximumOneHourMomentumPercent) {
    reasons.push("Token one-hour momentum exceeds the anti-chasing maximum.");
  }

  if (input.fiveMinuteMomentumPercent === null || !Number.isFinite(input.fiveMinuteMomentumPercent)) {
    missingEvidence.push("Token five-minute momentum data is unavailable.");
  } else if (input.fiveMinuteMomentumPercent > RISK_RULES.maximumFiveMinuteMomentumPercent) {
    reasons.push("Token five-minute momentum exceeds the anti-chasing maximum.");
  }

  if (input.trendPass === null) missingEvidence.push("Trend confirmation is unavailable.");
  else if (!input.trendPass) reasons.push("Trend confirmation failed.");

  const approved = reasons.length === 0 && missingEvidence.length === 0;
  return {
    approved,
    positionTiersAllowed: approved
      ? input.btcHourlyChangePercent !== null && input.btcHourlyChangePercent <= -RISK_RULES.btcHourlyDropTriggerPercent
        ? [RISK_RULES.standardPositionPercent / 2, RISK_RULES.strongSignalPositionPercent / 2]
        : [RISK_RULES.standardPositionPercent, RISK_RULES.strongSignalPositionPercent]
      : [],
    reasons,
    missingEvidence
  };
}
