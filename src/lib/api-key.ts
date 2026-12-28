const format = (bytes: Uint8Array) => `kv_${bytes.toBase64({ alphabet: "base64url", omitPadding: true })}`;

export const newApiKey = () => format(crypto.getRandomValues(new Uint8Array(32)));

/** Always the same for the same two keys. Someone with only the old API key can't work it out. */
export const rotatedApiKey = (oldKey: string, idempotencyKey: string) =>
  format(new Bun.CryptoHasher("sha256", oldKey).update(idempotencyKey).digest());

/** The keys are 256 random bits, so a plain hash is enough. */
export const hashApiKey = (apiKey: string) => new Bun.CryptoHasher("sha256").update(apiKey).digest("hex");
