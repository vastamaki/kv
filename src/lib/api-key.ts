export const newApiKey = () =>
  `kv_${crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: "base64url", omitPadding: true })}`;

/** The keys are 256 random bits, so a plain hash is enough. */
export const hashApiKey = (apiKey: string) => new Bun.CryptoHasher("sha256").update(apiKey).digest("hex");
