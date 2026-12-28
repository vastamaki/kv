function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export const env = {
  PORT: Number(process.env.PORT ?? 3000),
  DATABASE_URL: required("DATABASE_URL"),
  // Registration is open, so this and the per-account limits are what bound the disk use.
  MAX_ACCOUNTS: Number(process.env.MAX_ACCOUNTS ?? 500),
  QUERY_TIMEOUT_MS: Number(process.env.QUERY_TIMEOUT_MS ?? 5000),
};
