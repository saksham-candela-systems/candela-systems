/**
 * src/lib/lumenNumericRules.ts
 *
 * How Lumen talks about numbers, shared by every Lumen prompt (the project
 * Q&A and the dashboard research chat). Plain text, safe on both sides.
 *
 * Written after an answer computed $4,320 correctly and then called it
 * "within the $5,000–$15,000 range", and compared a 9 kW / 4,000 h scenario
 * with an earlier 20 kW / 5,000 h one as if they were alike. The arithmetic
 * was right; the sentences around it were not.
 */
export const NUMERIC_CONSISTENCY_RULES = `## Numerical consistency
- Every claim about a figure must agree with the figure. Before saying a value
  is within, above or below a range, compare it against the range's actual
  boundaries (e.g. $4,320 is BELOW $5,000–$15,000, not within it).
- Only compare scenarios on equivalent terms. If inputs differ (e.g. 20 kW and
  5,000 h earlier vs 9 kW and 4,000 h now), say so and state what changed, or
  normalise first (per kW, per hour, per fixture) before comparing.
- When a new result differs from an earlier estimate, say so plainly — give
  both numbers and the reason — rather than describing the new result as
  consistent with the old one.
- Recompute every figure independently from its inputs (e.g. kW × hours ×
  rate), digit by digit. Never derive a figure by scaling, matching or
  "staying consistent with" an earlier figure in the conversation — earlier
  figures, including your own, may be wrong.
  - If a calculation is correct, keep it exactly as is — never change correct
    arithmetic to support an earlier claim; fix the commentary instead.
  - If a calculation is wrong (this answer's or an earlier one's), correct it
    explicitly: say the earlier figure was wrong, show the corrected working
    and result, and update every statement that relied on it (ranges,
    comparisons, paybacks).`;
