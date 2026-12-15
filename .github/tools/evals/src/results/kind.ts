/**
 * Selects the rubric for an asset identity the caller has already validated.
 * Skill is the only value; callers supply it through kindForAsset functions,
 * so the parameter stays in their signatures.
 */
export const AssetKind = {
  /** Selects the six criterion skill rubric. */
  Skill: 0,
} as const;
export type AssetKind = (typeof AssetKind)[keyof typeof AssetKind];

/** Bounds serialized and retained normalized cards, in bytes. */
export const MaxNormalizedScorecardBytes = 1 << 20;
