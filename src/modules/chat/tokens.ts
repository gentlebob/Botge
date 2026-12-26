/** @format */

// Tokens the provider wraps around the message (role markers etc.).
const TEMPLATE_OVERHEAD_TOKENS = 32;
const MAX_CALIBRATION = 3;

// Multiplier applied to the heuristic estimate. Starts at 1 and is raised
// whenever the provider reports more input tokens than estimated. It never
// goes down, so the history is trimmed early rather than late.
let calibration = 1;

/**
 * Heuristic token count, uncalibrated. Some tokenizers split every digit, and
 * ordinary text is ~4 chars per token, so this usually overestimates rather than under.
 */
export function estimateTokensRaw(text: string): number {
  const digits = text.length - text.replace(/\d+/g, '').length;

  return digits + Math.ceil((text.length - digits) / 4) + 1;
}

/**
 * Convert a raw estimate to the expected real token count, using the
 * calibration learned from the provider's reported prompt sizes.
 */
export function calibrateTokens(rawTokens: number): number {
  return Math.ceil(rawTokens * calibration);
}

/**
 * Raise the calibration when the provider counted more tokens for `content` than estimated.
 */
export function updateCalibration(content: string, actualTokens: number): void {
  const ratio = actualTokens / (estimateTokensRaw(content) + TEMPLATE_OVERHEAD_TOKENS);
  if (ratio <= calibration) return;

  // A small margin so the next similar prompt doesn't land exactly on the limit.
  calibration = Math.min(ratio * 1.05, MAX_CALIBRATION);
  console.warn(
    `⚠️  Token estimate was low (${actualTokens} actual), calibration now ×${calibration.toFixed(2)}`
  );
}
