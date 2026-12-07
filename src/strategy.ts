import type { SolanaTokenMarket, SolanaTokenSafety } from "./market-data";
import { validatePaperEntry, type EntryRiskResult } from "./risk-engine";

export interface SafetyEvidence {
  report: SolanaTokenSafety;
  stale: boolean;
}

export interface ValidatedCandidate {
  token: SolanaTokenMarket;
  safety: SolanaTokenSafety;
  validation: EntryRiskResult;
  positionPercent: 2.5 | 4 | 5 | 8;
}

export interface CandidateEvaluation {
  token: SolanaTokenMarket;
  safety: SolanaTokenSafety | null;
  validation: EntryRiskResult;
  positionPercent: 2.5 | 4 | 5 | 8 | null;
  safetyReportStale: boolean;
}

export function evaluateSolanaCandidateDiagnostics(
  tokens: SolanaTokenMarket[],
  safetyEvidence: SafetyEvidence[],
  btcHourlyChangePercent: number | null,
  marketDataFresh: boolean
): CandidateEvaluation[] {
  const safetyByAddress = new Map(
    safetyEvidence.map((item) => [item.report.address, item])
  );

  return tokens.map((token): CandidateEvaluation => {
    const evidence = safetyByAddress.get(token.address);
    const safety = evidence?.report ?? null;
    const trendPass = token.change1hPercent === null || token.change5mPercent === null
      ? null
      : token.change1hPercent > 0 && token.change5mPercent > 0;

    const validation = validatePaperEntry({
      priceUsd: token.priceUsd,
      liquidityUsd: token.liquidityUsd ?? safety?.liquidityUsd ?? null,
      marketCapUsd: token.marketCapUsd,
      top10HolderPercent: safety?.top10HolderPercent ?? null,
      mintAuthorityRevoked: safety?.mintAuthorityRevoked ?? null,
      freezeAuthorityRevoked: safety?.freezeAuthorityRevoked ?? null,
      metadataMutable: safety?.metadataMutable ?? null,
      rugCheckScoreNormalized: safety?.riskScoreNormalized ?? null,
      rugged: safety?.rugged ?? null,
      btcHourlyChangePercent,
      oneHourMomentumPercent: token.change1hPercent,
      fiveMinuteMomentumPercent: token.change5mPercent,
      trendPass,
      marketDataFresh: marketDataFresh && Boolean(evidence) && !evidence?.stale
    });

    if (!safety || !validation.approved) {
      return {
        token,
        safety,
        validation,
        positionPercent: null,
        safetyReportStale: evidence?.stale ?? false
      };
    }

    const strongMomentum =
      (token.change1hPercent ?? 0) >= 5 &&
      (token.change5mPercent ?? 0) >= 2;
    const allowedTiers = validation.positionTiersAllowed;
    const positionPercent = (strongMomentum ? allowedTiers[1] : allowedTiers[0]) as 2.5 | 4 | 5 | 8;

    return {
      token,
      safety,
      validation,
      positionPercent,
      safetyReportStale: evidence?.stale ?? false
    };
  });
}

export function evaluateSolanaCandidates(
  tokens: SolanaTokenMarket[],
  safetyEvidence: SafetyEvidence[],
  btcHourlyChangePercent: number | null,
  marketDataFresh: boolean
): ValidatedCandidate[] {
  return evaluateSolanaCandidateDiagnostics(
    tokens,
    safetyEvidence,
    btcHourlyChangePercent,
    marketDataFresh
  ).filter((item): item is CandidateEvaluation & {
    safety: SolanaTokenSafety;
    positionPercent: 2.5 | 4 | 5 | 8;
  } => item.validation.approved && item.safety !== null && item.positionPercent !== null)
    .map((item) => ({
      token: item.token,
      safety: item.safety,
      validation: item.validation,
      positionPercent: item.positionPercent
    }));
}
