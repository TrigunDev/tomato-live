# Tomato Live â€” order dispatch and live tracking backend

A modular TypeScript/Express backend for food ordering, payment-gated acceptance, asynchronous rider dispatch, rider location ingestion and SSE tracking. The HTTP API never performs dispatch work inline.

## Stack

- Node.js 22+, TypeScript, Express, Zod, JWT
- PostgreSQL + Prisma (transactional source of truth)
- Redis GEO + heartbeat keys for current rider locations
- BullMQ dispatch queue and independent worker
- Server-Sent Events for order tracking
- Swagger UI at `/docs`

## Run locally

```bash
cp .env.example .env
docker compose up -d
npm install
npx prisma generate
npx prisma db push
npm run dev
```

Run the worker in a second terminal:

```bash
npm run worker
```

API: `http://localhost:3000`; docs: `http://localhost:3000/docs`; health: `GET /health`.

For production, use managed PostgreSQL and Redis, set strong `JWT_SECRET`, `WEBHOOK_SECRET`, `DATABASE_URL`, `REDIS_URL`, and run `npm run build`, `npx prisma migrate deploy`, `npm start`, and `npm run worker` as separate processes. The API and worker can be deployed from the same image/repository as two services.

## Environment

See `.env.example`. The required evaluation webhook secret is `whsec_aiopen_r2_test`; keep it in deployment secrets, never commit it. `EVAL_ENABLED=true` enables the test fixture endpoint and should only be used in the evaluation deployment.

## API contract

All API paths are under `/api`. Register/login are `/api/auth/register` and `/api/auth/login`. Protected routes use `Authorization: Bearer <JWT>`.

| Method | Path | Role / purpose |
|---|---|---|
| POST | `/api/orders` | Customer creates order; requires `Idempotency-Key` |
| POST | `/api/orders/:id/status` | Restaurant/rider/admin legal state transition |
| GET | `/api/orders/:id` | Read order |
| GET | `/api/orders/:id/track` | Customer/restaurant SSE stream |
| POST | `/api/riders/:id/location` | Rider location ping |
| GET | `/api/riders/:id/offers` | Rider pending offers |
| POST | `/api/riders/:id/offers/:offerId/accept` | Accept a live offer |
| POST | `/api/payments/webhook` | Signed mock payment webhook |
| POST | `/api/support/ask` | Grounded customer support and ops delay explanation |
| POST | `/api/eval/actors` | Test actors; only when `EVAL_ENABLED=true` |

### Evaluation fixture

```json
POST /api/eval/actors
{
  "riders": 100,
  "restaurants": 5,
  "customers": 200,
  "near": { "lat": 15.3647, "lng": 75.1240 },
  "rider_capacity": 2
}
```

Returns rider, restaurant and customer IDs/tokens. Rider IDs in the fixture are Rider profile IDs (used in `/api/riders/:id/...`).

### Payment webhook signing

Sign the exact raw request body:

```js
const t = Math.floor(Date.now() / 1000).toString();
const v1 = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET)
  .update(`${t}.${rawBody}`).digest('hex');
// X-Signature: t=<t>,v1=<v1>
```

Body: `{"id":"evt_unique","type":"payment.succeeded","data":{"order_id":"<uuid>","amount":123.45}}`.
The timestamp tolerance is five minutes; event IDs are unique in PostgreSQL; amount must exactly match the order total. A repeated event ID is rejected with HTTP 409 (DUPLICATE_WEBHOOK) and cannot repeat the payment transition. Signature verification uses HMAC-SHA256 and a timing-safe comparison.

### SSE

`GET /api/orders/:id/track` returns `text/event-stream`. It first sends a `snapshot` event, then `update` events. Example:

```text
event: snapshot
data: {"order_id":"...","status":"READY",...}

event: update
data: {"orderId":"...","type":"rider.location",...}
```

## State and dispatch rules

- State path: `PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED`; cancellation is allowed from `PLACED`, `ACCEPTED`, or `READY`.
- Payment webhook is the only path that changes payment to `PAID` and advances `PLACED` to `ACCEPTED`. `READY` is rejected until paid.
- Moving to `READY` enqueues a BullMQ job and returns immediately. Worker finds nearest riders via Redis GEO.
- Each offer reserves one rider capacity slot in a PostgreSQL transaction. The order row is locked before an offer is written; the rider row is then locked and capacity checked/updated before the offer is created. A unique active offer pointer plus conditional checks prevent two simultaneous offers/assignments for the same order.
- Offer expiry is 30 seconds by default. Expiry releases the capacity reservation and enqueues another dispatch attempt. Late acceptance is rejected by checking offer status, expiry and the order's active offer pointer inside a transaction.
- A rider's heartbeat expires after 60 seconds. Redis TTL makes stale GEO entries harmless: the dispatcher only considers DB-active riders with a recent heartbeat; stale rider records are marked offline by the worker maintenance sweep.
- Location updates are latest-value writes to Redis GEO/hash, not an append-only database write per ping. Order events are persisted for audit and published to Redis for SSE.

## AI support and delay classification

`POST /api/support/ask` uses Groq (when `GROQ_API_KEY` is configured) only to classify a customer question as `tracking`, `delay`, or `status`. The model receives only the question text; it does not receive order records, customer data, or rider coordinates, and it never generates the answer or supplies order facts. The backend constructs the response exclusively from PostgreSQL order status and event history plus the latest Redis rider location. If Groq is not configured, times out, or returns an invalid response, deterministic keyword classification is used instead. The response includes `support_mode` (`groq` or `fallback`) so callers can identify the path used.

Set `GROQ_API_KEY` and optionally `SUPPORT_AI_MODEL` in the environment to enable Groq classification. The default model is `openai/gpt-oss-20b`. Groq is optional; support remains available through the deterministic fallback.

## Tests and simulator

```bash
npm test
npm run simulator
npm run load-test
```

The simulator is intended to generate dispatch load after the API and worker are running. See `src/simulator.ts`.

## Feature status

- [x] JWT authentication and role checks
- [x] Zod request validation and consistent JSON errors
- [x] Idempotent order creation via customer + idempotency key
- [x] Payment-gated order acceptance, signed webhook and event dedupe
- [x] Async dispatch queue, sequential offers and expiry checks
- [x] Atomic rider capacity reservation under concurrent order dispatch
- [x] Redis GEO latest rider position and heartbeat TTL
- [x] SSE snapshot + event stream
- [x] Evidence-grounded support with optional Groq intent classification and deterministic fallback
- [x] OpenAPI/Swagger endpoint
- [x] Straight-line ETA estimate from fresh rider location (null when unavailable); road-network traffic-aware ETA remains future work
- [x] Stale-rider DB sweep after 60 seconds
- [ ] Integration race tests against PostgreSQL/Redis
- [ ] Two-order route batching and surge pricing

## AI usage log

AI assistance was used to draft the initial project structure, API implementation, schema, and documentation. Human review, dependency installation, migration, security review, concurrency tests, and deployment validation remain required before production use.

## Security notes

Never expose `EVAL_ENABLED=true` on a public production service except the isolated evaluator deployment. Rotate all secrets. Use TLS, managed Redis/Postgres, backups, structured logs, alerting, and a secrets manager. The mock payment webhook is for evaluation only; production payment providers require provider-specific verification and reconciliation.
