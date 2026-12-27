/**
 * Extracts an explicit per-request rupee budget limit stated by the user
 * (e.g., "under ₹300", "below Rs. 350", "budget of 400", "within 500", "300 ke andar").
 * Returns null if no limit is stated. Never affects the > ₹2,000 high-value confirmation threshold.
 */
export function extractRequestBudgetInr(text: string): number | null {
  const cleaned = text.replace(/,/g, "").toLowerCase();

  const patterns = [
    /\b(?:under|below|within|max|maximum|upto|up to|at most|less than|budget(?:\s+of|\s+is)?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b/i,
    /(?:<=|≤)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b/i,
    /(?:₹|\b(?:rs\.?|inr)\b)\s*(\d{2,6})\s*(?:ke\s*andar|ke\s*under|ke\s*neeche|se\s*kam|tak|or\s*less|max|limit|budget)\b/i,
    /\b(\d{2,6})\s*(?:rs\.?|rupaye|rupees?)?\s*(?:ke\s*andar|ke\s*under|ke\s*neeche|se\s*kam|tak)\b/i,
  ];

  for (const re of patterns) {
    const match = re.exec(cleaned);
    if (match?.[1]) {
      const value = Number(match[1]);
      if (Number.isInteger(value) && value > 0 && value <= 100_000) {
        return value;
      }
    }
  }
  return null;
}

/**
 * Resolves which budget applies to a cart/preview check:
 * - If the user stated a limit for this request, use it (even if higher than profile budget).
 * - Otherwise fall back to the profile's default_budget.
 */
export function resolveEffectiveBudget(
  profileDefaultBudget: number | null,
  requestBudgetOverride?: number | null,
): number | null {
  if (requestBudgetOverride !== undefined && requestBudgetOverride !== null && requestBudgetOverride > 0) {
    return requestBudgetOverride;
  }
  return profileDefaultBudget;
}
