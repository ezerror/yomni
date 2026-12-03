const cache = new Map();
let cachedCharacters = 0;
const maxCachedCharacters = 4_000_000;

/** Same o200k probe as Snow; provider usage and context errors remain authoritative. */
exports.countTextTokens = function countTextTokens(text) {
  if (!text) return 0;
  const existing = cache.get(text);
  if (existing !== undefined) {
    cache.delete(text);
    cache.set(text, existing);
    return existing;
  }
  // Keep the synchronous API while loading the vocabulary on its first use.
  const { countTokens } = require("gpt-tokenizer/encoding/o200k_base");
  const count = countTokens(text, { disallowedSpecial: new Set() });
  if (text.length <= maxCachedCharacters) {
    while (
      cache.size >= 256 ||
      cachedCharacters + text.length > maxCachedCharacters
    ) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
      cachedCharacters -= oldest.length;
    }
    cache.set(text, count);
    cachedCharacters += text.length;
  }
  return count;
};
