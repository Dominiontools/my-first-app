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

export function evaluateSolanaCandidates(
  tokens: SolanaTokenMarket[],
  safetyEvidence: SafetyEvidence[],
  btcHourlyChangePercent: number | null,
  marketDataFresh: boolean
): ValidatedCandidate[] {
  const safetyByAddress = new Map(
    safetyEvidence.map((item) => [item.report.address, item])
  );

  return tokens.map((token): ValidatedCandidate | null => {
    const evidence = safetyByAddress.get(token.address);
    const safety = evidence?.report;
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
      trendPass,
      marketDataFresh: marketDataFresh && Boolean(evidence) && !evidence?.stale
    });

    if (!safety || !validation.approved) return null;

    const strongMomentum =
      (token.change1hPercent ?? 0) >= 5 &&
      (token.change5mPercent ?? 0) >= 2;
    const basePositionPercent: 5 | 8 = strongMomentum ? 8 : 5;
    const btcRiskOff = btcHourlyChangePercent !== null && btcHourlyChangePercent <= -2.5;
    const positionPercent: 2.5 | 4 | 5 | 8 = btcRiskOff
      ? (basePositionPercent / 2) as 2.5 | 4
      : basePositionPercent;

    return {
      token,
      safety,
      validation,
      positionPercent
    };
  }).filter((candidate): candidate is ValidatedCandidate => candidate !== null);
}
