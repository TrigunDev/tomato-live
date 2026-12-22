# Architecture and Engineering Decisions

## System Architecture

```mermaid
flowchart LR
  C[Customer / Restaurant / Rider] --> API[Express API]
  API --> PG[(PostgreSQL / Prisma)]
  API --> GEO[(Redis GEO + Location + Heartbeat)]
  API --> Q[BullMQ Dispatch Queue]
  Q --> W[Dispatch Worker]
  W --> GEO
  W --> PG
  API --> PUB[Redis Pub/Sub]
  W --> PUB
  PUB --> SSE[SSE Tracking Clients]
  API --> PAY[Signed Payment Webhook]
  PAY --> PG
```

## Core Invariants

1. **PostgreSQL is authoritative.** Order state, offers, rider capacity, payment events, and durable order events are stored in PostgreSQL. Redis provides geospatial rider discovery, latest-location data, heartbeat keys, and event transport.

2. **Dispatch is asynchronous.** When an eligible order transitions to `READY`, the API enqueues a BullMQ job. Rider matching and offer creation are handled by the independent dispatch worker, not inside the order-status HTTP request.

3. **Transactional rider assignment.** The worker locks the order row before checking its active offer. It then locks the candidate rider row and validates rider activity, heartbeat freshness, and available capacity. Capacity reservation and offer creation occur in the same database transaction.

4. **Offer acceptance and expiry are concurrency-safe.** An order references its current offer through `activeOfferId`. Acceptance locks the order, reloads the offer, and verifies that it remains pending, unexpired, and associated with that order. Expiry performs corresponding transactional checks before expiring the offer, releasing capacity, and scheduling another dispatch attempt.

5. **Capacity is reserved when an offer is created.** This prevents simultaneous offers from exceeding rider capacity. Expiry releases the reservation. Cancellation releases a pending offer reservation or an assigned rider's capacity. Delivery releases the accepted rider assignment.

6. **No decline workflow is currently implemented.** Offer handling supports acceptance and automatic expiry. A rider decline endpoint and corresponding capacity-release behavior are not part of the current implementation.

7. **Rider locations and heartbeats have different storage responsibilities.** Redis stores geospatial coordinates, latest-location data, and expiring heartbeat keys. Rider location requests also update `lastSeenAt` and `isActive` in PostgreSQL. The worker periodically marks stale database rider records inactive.

8. **Order events are durable.** Order and dispatch events are persisted in PostgreSQL and published through Redis Pub/Sub for live tracking.

## Data Model

- **User:** Account identity, authentication information, and JWT role.
- **Rider:** Rider profile, capacity, active load, activity status, and heartbeat timestamp.
- **Order:** Customer, restaurant, assigned rider, lifecycle status, payment status, total, pickup/drop-off coordinates, and idempotency key.
- **Offer:** Rider assignment offer, status, and expiration timestamp.
- **PaymentEvent:** Unique payment provider event ID for duplicate-event protection.
- **OrderEvent:** Persistent order and dispatch event history.

## Dispatch and Concurrency

Redis GEO is used to identify nearby rider candidates. PostgreSQL transactions and row-level locks provide the assignment correctness boundary.

The dispatch worker validates rider activity, location freshness, and capacity before creating an offer.

An offer reserves one capacity slot immediately. Acceptance assigns the rider without reserving capacity a second time.

Expired offers release their capacity reservation and trigger another dispatch attempt. Late acceptance is rejected through transactional validation of offer status, expiry, and the order's active offer reference.

The dispatch queue uses retry and backoff settings to handle transient processing failures. Completed and failed dispatch jobs can be re-enqueued.

## Location and Tracking

Rider coordinates are stored in Redis GEO, with latest-location data and heartbeat information maintained separately.

The heartbeat freshness window defaults to 60 seconds. Redis heartbeat keys expire automatically, and the worker periodically marks stale database rider records inactive.

The latest-location hash has a longer TTL than the heartbeat key. Location readers validate freshness rather than assuming that the presence of a Redis entry means the location is current.

Rider location updates also refresh the corresponding PostgreSQL rider heartbeat fields.

Server-Sent Events provide one-way live tracking. Redis Pub/Sub distributes updates across API instances, while clients can reconnect and receive a fresh tracking snapshot.

## Payment Processing

The payment webhook uses HMAC-SHA256 signature verification.

The backend validates the signature, timestamp tolerance, unique event ID, and payment amount before applying the payment transition.

Payment event IDs are persisted to prevent duplicate processing.

The current payment integration is intended for evaluation and development. Production integration requires provider-specific signature verification, reconciliation, refunds, and durable event processing.

## Delivery ETA

ETA calculations use a transparent straight-line distance estimate based on the latest available rider location and configured average speed.

This is an approximation, not a road-route prediction.

Production ETA should incorporate road-routing data, traffic, pickup time, and delivery service-time estimates. Missing or stale rider locations must not be presented as reliable live ETAs.

## AI-Assisted Customer Support

Groq is optionally used to classify customer support questions into supported intents.

The AI model is used for intent classification, not for generating order facts.

The backend retrieves order status and event history from PostgreSQL and rider location from Redis. Customer, order, and rider records are not sent to the model.

When Groq is unavailable or returns an invalid classification, deterministic keyword-based fallback classification is used.

## Trade-offs and Production Follow-ups

- **Redis GEO:** Provides efficient nearby-rider candidate ordering. Stale GEO entries may remain temporarily, but the worker validates rider activity and heartbeat freshness against PostgreSQL.
- **PostgreSQL locking:** Keeps assignment correctness in the database rather than relying on Redis-only locks.
- **BullMQ:** Separates dispatch processing from API request handling and supports retry/backoff behavior.
- **SSE:** Provides simpler one-way tracking updates than WebSockets. Redis Pub/Sub supports update distribution across API instances, and reconnecting clients receive a fresh snapshot.
- **ETA:** Straight-line distance is suitable for an initial estimate but should eventually be replaced by road-routing and traffic-aware calculations.
- **Payment:** The current signed webhook is an evaluation integration, not a complete payment-provider implementation.

### Production Improvements

Before production use, consider adding:

- Road-routing and traffic-aware ETA.
- API rate limiting per actor.
- A rider offer decline workflow.
- Durable transactional outbox for queue publication.
- Provider-specific payment reconciliation and refund handling.
- Retry and dead-letter monitoring dashboards.
- Metrics, tracing, and structured operational monitoring.
- Audit retention policies.
- Integration tests for assignment, acceptance, expiry, and cancellation races.
- Dispatch partitioning by city or geospatial region for higher throughput.
- Candidate scan limits and additional load testing against production-like PostgreSQL and Redis infrastructure.
