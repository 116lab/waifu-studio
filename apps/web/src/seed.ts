/** Return a uniformly distributed safe integer from 0 through 2^53 - 1. */
export function randomSeed(): number {
  const words = crypto.getRandomValues(new Uint32Array(2));
  const highBits = BigInt(words[0]! & 0x001f_ffff);
  const lowBits = BigInt(words[1]!);
  return Number((highBits << 32n) | lowBits);
}
