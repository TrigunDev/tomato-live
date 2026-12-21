# Architecture and engineering decisions

```mermaid
flowchart LR
  C[Customer / Restaurant / Rider] --> API[Express API]
  API --> PG[(PostgreSQL / Prisma)]
  API --> GEO[(Redis GEO + heartbeat)]
  API --> Q[BullMQ dispatch queue]
  Q --> W[Dispatch worker]
  W --> GEO
  W --> PG
  API --> PUB[Redis Pub/Sub]
  W --> PUB
  PUB --> SSE[SSE tracking clients]
  API --> PAY[Signed payment webhook]
  PAY --> PG
```

## Core invariants

1. PostgreSQL is authoritative for order state, offers, rider capacity and payment events. Redis is a fast, replaceable latest-location index and event transport.
2. The HTTP `READY` transition enqueues a job; the worker owns matching and never runs in the order-status request.
3. The worker locks the order row before checking `activeOfferId`, then locks the candidate rider row and checks `isActive`, `lastSeenAt` and `activeLoad < capacity`. The capacity increment and offer creation are committed in the same transaction. Concurrent jobs for one order serialize on its row; jobs for different orders serialize only when they contend for the same rider.
4. One pending offer is referenced by `Order.activeOfferId`. The offer has a hard expiry. Acceptance locks the order and re-reads the offer, verifies it is still pending/unexpired and is still the order's active offer, then marks it accepted and assigns the rider atomically. Expiry takes the same order lock, re-reads state, expires only a still-pending offer, releases capacity and enqueues the next candidate. Thus a late accept cannot resurrect an expired offer.
5. Rider capacity is reserved when an offer is made, not when accepted. This prevents simultaneous offers from oversubscribing the rider. Decline/expiry/cancel releases the reservation; delivery releases an accepted assignment.
6. Location pings overwrite one Redis GEO coordinate and one timestamp hash. Heartbeat TTL is 60 seconds; the worker marks DB riders offline after that window. Location messages are published without writing every GPS ping to PostgreSQL. State changes and dispatch decisions are persisted as order events.

## Data model

- `User`: identity and JWT role.
- `Rider`: rider profile, capacity, active load and heartbeat timestamp.
- `Order`: customer, restaurant, rider, lifecycle state, payment state, total, pickup/dropoff coordinates and idempotency key.
- `Offer`: sequential rider offer with pending/accepted/expired status and expiry.
- `PaymentEvent`: provider event ID as primary key for replay-safe idempotency.
- `OrderEvent`: durable order/dispatch audit history.

## Trade-offs and production follow-ups

- Redis GEO is used for nearest-rider candidate ordering; PostgreSQL locks and constraints remain the correctness boundary. A stale GEO member can remain until cleanup, but the worker rejects it using the DB heartbeat and active flag.
- ETA uses a transparent straight-line distance at a configurable average speed. Production ETA should use a road-routing provider, traffic and pickup/dropoff service-time estimates; no route ETA is fabricated when no location is available.
- SSE is simpler than WebSockets for one-way customer tracking. Redis Pub/Sub fans out updates across API instances; clients reconnect and receive a fresh snapshot.
- The evaluator's HMAC webhook is a mock payment integration. Production needs provider-specific signature semantics, reconciliation, refund handling and a durable outbox.
- For higher dispatch throughput, partition queue workers by city/geohash, cap candidate scans, use a PostGIS/Redis GEO index per city and add load tests against real PostgreSQL/Redis. Do not move assignment correctness into Redis-only locks.
- Before production: add road ETA, rate limits per actor, robust webhook outbox, retry/dead-letter dashboards, metrics/tracing, audit retention, integration race tests and a database-backed transactional outbox for queue publication.
