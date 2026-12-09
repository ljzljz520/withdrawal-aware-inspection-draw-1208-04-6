// Deterministic 32-bit PRNG: splitmix32 seeding + xoshiro128** stream.
// Output is a 32-bit word multiplied by 9 (the xoshiro128** scrambler); 9 and
// 2^32 are coprime, so the full period is retained. randBelow rejects the
// short high tail instead of taking a bare modulo.
// No BigInt in the hot path.

export function splitmix32(x) {
  let a = (x + 0x9e3779b9) >>> 0;
  a = (a ^ (a >>> 16)) >>> 0;
  a = Math.imul(a, 0x21f0aaad) >>> 0;
  a = (a ^ (a >>> 15)) >>> 0;
  a = Math.imul(a, 0x735a2d97) >>> 0;
  return (a ^ (a >>> 15)) >>> 0;
}

export function mixSeed(base, tag) {
  return splitmix32((base ^ tag) >>> 0);
}

export function makeRng(seed) {
  let s0 = splitmix32((seed ^ 0x9e3779b1) >>> 0);
  let s1 = splitmix32((seed ^ 0x85ebca6b) >>> 0);
  let s2 = splitmix32((seed ^ 0xc2b2ae35) >>> 0);
  let s3 = splitmix32((seed ^ 0x27d4eb2f) >>> 0);
  if ((s0 | s1 | s2 | s3) === 0) s0 = 1;
  if ((s0 | s1 | s2 | s3) === 0) s1 = 2;

  const rotl = (x, k) => ((x << k) | (x >>> (32 - k))) >>> 0;

  return function next() {
    const result = Math.imul(rotl(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;

    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;
    s2 = (s2 ^ t) >>> 0;
    s3 = rotl(s3, 11);

    return result;
  };
}

export function randBelow(rng, n) {
  if (n <= 1) return 0;
  const limit = 4294967296 - (4294967296 % n);
  let r = rng();
  while (r >= limit) r = rng();
  return r % n;
}

// Uniform ordered sample of `take` distinct entries from a fresh copy of ids.
// Only the first `take` positions are shuffled, which is enough for a draw.
export function partialShuffle(rng, ids, take) {
  const arr = ids.slice();
  const k = Math.min(take, arr.length);
  for (let i = 0; i < k; i += 1) {
    const j = i + randBelow(rng, arr.length - i);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr.slice(0, k);
}
