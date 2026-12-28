# kv

A key-value API: register for an API key, then store JSON under string keys.
Built with Bun, Elysia, Drizzle and Postgres. Runs at <https://kv.vastamaki.dev>.

```bash
curl -X POST https://kv.vastamaki.dev/v1/register
# {"accountId":"…","apiKey":"kv_…"}

export KV_KEY=kv_…
curl -X PUT https://kv.vastamaki.dev/v1/kv/user:42 \
  -H "Authorization: Bearer $KV_KEY" -H "Content-Type: application/json" \
  -d '{"value": {"theme": "dark"}, "ttlSeconds": 3600}'

curl https://kv.vastamaki.dev/v1/kv/user:42 -H "Authorization: Bearer $KV_KEY"
curl "https://kv.vastamaki.dev/v1/kv?prefix=user:" -H "Authorization: Bearer $KV_KEY"
```

- Docs: [`/openapi`](https://kv.vastamaki.dev/openapi)
- OpenAPI spec: [`/openapi/json`](https://kv.vastamaki.dev/openapi/json)

The API key is shown once and stored only as a hash. If it's lost, so is access
to the account.

Replace the key with `POST /v1/account/rotate-key`. Send a random UUID as
`Idempotency-Key`: if the response gets lost, repeating the request returns the
same new key.

## Limits

|             |                                                                   |
| ----------- | ----------------------------------------------------------------- |
| Per account | 10 MiB and 10,000 keys (`max_bytes` and `max_keys` in `accounts`) |
| Per value   | 256 KiB as JSON                                                   |
| Key         | 1 to 256 of `A-Z a-z 0-9 _ . : @ ~ -`                             |
| Accounts    | 500 (`MAX_ACCOUNTS`)                                              |
| Numbers     | 64-bit floats, so send larger or more precise ones as strings     |

Request rate limits are the reverse proxy's job; the app has none.
The app only refuses large request bodies (503 `busy`) while it already holds
32 MiB of them.

## Development

```bash
bun install
cp .env.example .env
docker compose up -d --wait
bun run dev
```

|               |                                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| `src/modules` | One folder per feature: endpoints (`index.ts`), schemas (`model.ts`), logic and queries (`service.ts`) |
| `src/plugins` | API key check, error responses, OpenAPI docs                                                           |
| `src/db`      | Schema, connection pool, migrations                                                                    |

`bun test` runs against the same Postgres, in its own database. After changing
`src/db/schema.ts`, run `bun run db:generate`. The server applies migrations when
it starts.

Postgres 18 or newer is needed, for `uuidv7()`.
