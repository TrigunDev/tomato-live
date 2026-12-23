# Tomato Live — Order Dispatch and Live Tracking Backend

A TypeScript and Express backend for food ordering, payment-gated order processing, automated rider dispatch, live location tracking, and real-time delivery updates.

The system uses PostgreSQL as its source of truth, Redis for geospatial rider discovery and location data, and BullMQ for asynchronous dispatch and offer-expiry processing.

## Technology Stack

- **Runtime:** Node.js 22+
- **Language:** TypeScript
- **API:** Express.js
- **Validation:** Zod
- **Authentication:** JWT and role-based authorization
- **Database:** PostgreSQL
- **ORM:** Prisma
- **Geospatial search and caching:** Redis GEO
- **Background processing:** BullMQ
- **Real-time updates:** Server-Sent Events (SSE)
- **API documentation:** OpenAPI 3.0 and Swagger UI
- **AI integration:** Optional Groq API for support intent classification
- **Testing:** Jest and TypeScript-based simulation/load testing

## Features

### Authentication and Authorization
- JWT-based authentication.
- Role-based access control.
- Request validation using Zod.

### Order Management
- Customer order creation.
- Idempotency-key support for order creation.
- Validated order lifecycle transitions.
- Payment-gated order acceptance.
- Persistent order event history.

### Payment Integration
- HMAC-SHA256 payment webhook verification.
- Timestamp validation.
- Timing-safe signature comparison.
- Duplicate webhook event protection.
- Payment amount validation.

### Automated Rider Dispatch
- Asynchronous dispatch using BullMQ.
- Nearby rider discovery using Redis GEO.
- Rider activity and location freshness checks.
- Rider capacity validation.
- Automatic dispatch retries.

### Offer Management
- Time-limited rider offers.
- Configurable offer expiry.
- Automatic capacity release when offers expire.
- Reassignment after offer expiry.
- Validation against late or duplicate offer acceptance.

### Batch Delivery
- Multiple orders grouped into a dispatch batch.
- Batch offers for eligible riders.
- Batch acceptance through a dedicated endpoint.
- Transactional assignment and capacity validation.

### Concurrency Safety
- PostgreSQL transactions.
- Row-level locking.
- Atomic rider capacity reservation.
- Protection against duplicate rider assignments and invalid state transitions.

### Live Rider Tracking
- Redis-based geospatial rider locations.
- Rider heartbeat monitoring.
- Automatic offline detection.
- Stale location rejection.

### Real-Time Updates
- Server-Sent Events for order tracking.
- Initial tracking snapshots.
- Live order and rider event updates.

### Delivery ETA
- Distance-based ETA estimates using fresh rider location data.

### AI-Assisted Customer Support
- Optional Groq-powered intent classification.
- Database-grounded order status and tracking responses.
- Deterministic fallback when AI classification is unavailable.
- Customer and rider records are not sent to the AI model.

### Developer Tools
- OpenAPI 3.0 specification.
- Interactive Swagger documentation.
- Automated tests.
- Order and rider simulator.
- Dispatch load testing.

## Feature Status

| Feature | Status |
|---|---|
| Authentication and role-based authorization | Implemented |
| Order creation and lifecycle management | Implemented |
| Payment webhook verification | Implemented and production-verified |
| Automated rider dispatch | Implemented and production-verified |
| Rider offer expiry and reassignment | Implemented |
| Multi-order batch dispatch and acceptance | Implemented and production-verified |
| Rider location updates | Implemented |
| Live order tracking | Implemented |
| Delivery ETA | Implemented |
| AI-assisted customer support | Implemented with optional Groq integration |
| Swagger API documentation | Available |
| Production API and worker deployment | Deployed |

## Production Deployment

The production API is deployed on Render, with PostgreSQL and Redis provided by managed services.

- **Live API:** https://tomato-live-api-x6ea.onrender.com
- **Health check:** https://tomato-live-api-x6ea.onrender.com/health
- **Interactive Swagger documentation:** https://tomato-live-api-x6ea.onrender.com/docs

The production deployment has been verified for:
- Customer registration and authentication.
- Payment webhook signature verification.
- Order delivery lifecycle transitions.
- Multi-order batch dispatch and rider acceptance.

The deployed service uses a combined startup process to run the API and dispatch worker.

Availability of the live service depends on the hosting provider and its service limits.

## Prerequisites

Install the following before running the project:

- Node.js 22 or newer
- npm
- Git
- Docker Desktop or a compatible Docker Engine

## Local Setup

### 1. Clone the repository

```powershell
git clone https://github.com/TrigunDev/tomato-live.git
cd tomato-live
```

### 2. Configure environment variables

Create your local environment file:

```powershell
Copy-Item .env.example .env
```

Update `.env` with appropriate local values.

The example configuration uses the following local services:

- PostgreSQL: `localhost:5432`
- Redis: `localhost:6379`
- API: port `3000`

**Important:** The Docker Compose PostgreSQL service creates a database named `tomato`. The example database URL must therefore use `tomato`:

```text
postgresql://postgres:postgres@localhost:5432/tomato?schema=public
```

### 3. Start PostgreSQL and Redis

```powershell
docker compose up -d
```

Docker Compose starts:

- PostgreSQL 16 Alpine
- Redis 7 Alpine

### 4. Install dependencies

```powershell
npm install
```

### 5. Generate the Prisma client

```powershell
npm run prisma:generate
```

### 6. Apply database migrations

```powershell
npm run prisma:migrate
```

### 7. Start the API

Open the first terminal:

```powershell
npm run dev
```

### 8. Start the dispatch worker

Open a second terminal in the project directory:

```powershell
npm run worker
```

The API and worker run as separate processes during local development. Both must be running for automated dispatch, offer expiry, and periodic rider-offline detection.

## Local URLs

| Service | URL |
|---|---|
| API | `http://localhost:3000` |
| Health check | `http://localhost:3000/health` |
| Swagger UI | `http://localhost:3000/docs` |
| OpenAPI JSON | `http://localhost:3000/docs.json` |

## Environment Variables

Configure these values in `.env`.

| Variable | Example / Default | Description |
|---|---|---|
| `NODE_ENV` | `development` | Runtime environment |
| `PORT` | `3000` | API port |
| `DATABASE_URL` | PostgreSQL URL | PostgreSQL connection string |
| `REDIS_URL` | `redis://localhost:6379` | Redis connection string |
| `JWT_SECRET` | Development placeholder | JWT signing secret |
| `JWT_EXPIRES_IN` | `7d` | JWT expiration |
| `WEBHOOK_SECRET` | Evaluation placeholder | Payment webhook signing secret |
| `EVAL_ENABLED` | `true` in example | Enables evaluation actor creation |
| `DISPATCH_RADIUS_KM` | `5` | Rider search radius |
| `OFFER_TTL_SECONDS` | `30` | Rider offer expiration time |
| `LOCATION_TTL_SECONDS` | `60` | Rider heartbeat freshness window |
| `SUPPORT_AI_MODE` | `grounded` | Support response mode |
| `GROQ_API_KEY` | Empty | Optional Groq API key |
| `SUPPORT_AI_MODEL` | `openai/gpt-oss-20b` | Groq intent-classification model |

The example values are intended for local development and evaluation. Use private, strong secrets in other environments.

Production startup requires `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, and `WEBHOOK_SECRET`. Production JWT secrets must be at least 32 characters and cannot use the development placeholder.

Production startup rejects `EVAL_ENABLED=true`. Do not expose evaluation endpoints on a public production service.

Groq is optional. If it is not configured or unavailable, support intent classification uses a deterministic fallback.

## API Documentation

Interactive API documentation is available at:

```text
http://localhost:3000/docs
```

OpenAPI specification:

```text
http://localhost:3000/docs.json
```

Protected endpoints use JWT authentication:

```text
Authorization: Bearer <JWT>
```

### Main API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/register` | Register an account |
| POST | `/api/auth/login` | Authenticate and obtain a JWT |
| POST | `/api/orders` | Create an order |
| POST | `/api/orders/:id/status` | Update order status |
| GET | `/api/orders/:id` | Retrieve order details |
| GET | `/api/orders/:id/track` | Subscribe to live order tracking |
| POST | `/api/riders/:id/location` | Update rider location and heartbeat |
| GET | `/api/riders/:id/offers` | Retrieve rider offers |
| POST | `/api/riders/:id/offers/:offerId/accept` | Accept a rider offer |
| POST | `/api/riders/:id/batches/:batchId/accept` | Accept all offers in a dispatch batch |
| POST | `/api/payments/webhook` | Process a signed payment webhook |
| POST | `/api/support/ask` | Ask customer support |
| POST | `/api/eval/actors` | Create evaluation actors when enabled |

Refer to Swagger for the exact request schemas, response structures, authentication requirements, and available API operations.

## Testing and Test Accounts

No permanent shared production credentials are published in this repository.

To test the API:

1. Open the Swagger UI.
2. Register an account using the registration endpoint.
3. Authenticate using the login endpoint.
4. Use the returned JWT with the Swagger Authorize feature.
5. Follow the endpoint requirements for the relevant customer, restaurant, or rider workflow.

For dispatch and evaluation workflows, use the evaluation actor endpoint in a local development environment with `EVAL_ENABLED=true`.

Never use production credentials or real customer data for local testing.

## Order Lifecycle

The normal order lifecycle is:

```text
PLACED
   |
   v
ACCEPTED
   |
   v
READY
   |
   v
PICKED_UP
   |
   v
DELIVERED
```

Cancellation is supported from `PLACED`, `ACCEPTED`, and `READY`, subject to the backend's transition rules.

Payment must be successful before an order can transition to `READY`.

The payment webhook marks payment as paid and advances the order from `PLACED` to `ACCEPTED`.

Invalid transitions are rejected by the state machine.

## Automated Dispatch Architecture

Dispatch is asynchronous. The API does not perform rider discovery and assignment inline.

1. A restaurant marks a paid order as `READY`.
2. The API enqueues a dispatch job in BullMQ.
3. The independent worker processes the job.
4. Redis GEO identifies nearby riders.
5. PostgreSQL transactions validate rider activity, location freshness, and available capacity.
6. Rider offers are created and capacity is reserved.
7. Eligible orders can be grouped into a dispatch batch.
8. The rider can accept an individual offer or the eligible batch before expiry.
9. If an offer expires, the worker releases the reservation and schedules another dispatch attempt.

The dispatch worker also periodically checks expired offers and marks riders offline when their heartbeat becomes stale.

Default configuration:

| Setting | Default |
|---|---:|
| Dispatch radius | 5 km |
| Offer expiry | 30 seconds |
| Rider heartbeat freshness | 60 seconds |
| Worker concurrency | 50 |

## Payment Webhook

Payment webhook requests are authenticated using HMAC-SHA256.

The signature is calculated from the timestamp and exact raw request body:

```text
HMAC_SHA256(timestamp + "." + rawBody, WEBHOOK_SECRET)
```

The request uses the `X-Signature` header:

```text
X-Signature: t=<timestamp>,v1=<signature>
```

Example event:

```json
{
  "id": "evt_unique",
  "type": "payment.succeeded",
  "data": {
    "order_id": "<uuid>",
    "amount": 123.45
  }
}
```

The backend validates the signature, timestamp, unique event ID, and payment amount.

Repeated event IDs are rejected with HTTP 409 (`DUPLICATE_WEBHOOK`).

The example webhook secret is for local evaluation only. Use a strong private secret outside local development.

## Live Order Tracking

The tracking endpoint is:

```text
GET /api/orders/:id/track
```

It returns a Server-Sent Events stream using:

```text
Content-Type: text/event-stream
```

The stream sends an initial snapshot followed by live updates.

Example event structure:

```text
event: snapshot
data: {"order_id":"...","status":"READY"}

event: update
data: {"orderId":"...","type":"rider.location"}
```

Tracking updates can include order status changes, rider location updates, and delivery ETA information.

## Rider Location and Offline Detection

Rider coordinates are stored using Redis GEO, with latest-location data and heartbeat information maintained separately.

The backend uses heartbeat freshness to determine whether a rider is active.

With the default 60-second threshold:

- Rider location updates refresh heartbeat information.
- Stale heartbeat keys expire.
- The dispatch worker periodically marks stale database rider records inactive.
- Stale location data is rejected by the location reader.

This prevents dispatch from relying on outdated rider locations.

## AI-Assisted Customer Support

The endpoint is:

```text
POST /api/support/ask
```

The optional Groq integration classifies customer questions into intents such as:

- `tracking`
- `delay`
- `status`

The AI model is used for intent classification only.

Actual order information is retrieved by the backend from PostgreSQL, Redis, and persisted order events. Order records, customer details, and rider coordinates are not sent to the model.

If Groq is not configured, times out, or returns an invalid classification, deterministic keyword classification is used.

The response includes `support_mode` to identify whether the Groq or fallback classification path was used.

## Evaluation Actors

When `EVAL_ENABLED=true`, the evaluation endpoint can create test actors:

```text
POST /api/eval/actors
```

Example request:

```json
{
  "riders": 100,
  "restaurants": 5,
  "customers": 200,
  "near": {
    "lat": 15.3647,
    "lng": 75.1240
  },
  "rider_capacity": 2
}
```

This endpoint is intended for development and evaluation. It must not be enabled in production.

## Testing and Development Commands

### Build

```powershell
npm run build
```

### Automated tests

```powershell
npm test
```

### Watch tests

```powershell
npm run test:watch
```

### Run simulator

Ensure the API, worker, PostgreSQL, and Redis are running:

```powershell
npm run simulator
```

### Run load test

```powershell
npm run load-test
```

Use a development or test database for simulation and load testing. These operations create test data and should not be run against production data.

## Project Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the development API |
| `npm run build` | Compile TypeScript |
| `npm start` | Start the compiled API |
| `npm run worker` | Start the dispatch worker |
| `npm run prisma:generate` | Generate Prisma client |
| `npm run prisma:migrate` | Apply database migrations |
| `npm test` | Run tests |
| `npm run test:watch` | Run tests in watch mode |
| `npm run simulator` | Run the simulator |
| `npm run load-test` | Run the load test |

## Production Deployment Considerations

A production environment should provide:

- Managed PostgreSQL.
- Managed Redis.
- Strong JWT and webhook secrets.
- Reliable API and background worker processes.
- HTTPS/TLS.
- Database backups and monitoring.
- Restricted database and Redis network access.
- Secure environment-variable management.

The current deployment uses a combined startup entry point to run the API and dispatch worker together. For a separate-process deployment, the API and worker must both be started and monitored.

Typical production build and migration commands:

```bash
npm ci
npm run prisma:generate
npm run build
npm run prisma:migrate
```

The mock payment webhook is intended for evaluation and development. A production payment integration should also implement the provider's official verification, reconciliation, and settlement requirements.

## AI Usage Log

AI assistance was used during development for the following activities:

- Architecture planning and implementation guidance.
- TypeScript and Express implementation assistance.
- Debugging and troubleshooting application errors.
- Prisma, PostgreSQL, Redis, and BullMQ troubleshooting.
- API documentation and README improvements.
- Reviewing test workflows and production verification steps.

AI-generated suggestions were reviewed, adapted, and tested before being incorporated. The developer is responsible for the final implementation and understands the submitted code.

## Security Notes

- Never commit `.env` or expose credentials in source control.
- Use strong, private JWT and webhook secrets.
- Do not enable evaluation endpoints in production.
- Restrict PostgreSQL and Redis access to trusted services.
- Use HTTPS/TLS in deployed environments.
- Keep dependencies updated.
- Use managed backups, monitoring, and secure secret storage.

---

**Tomato Live** — Asynchronous food-order dispatch and real-time delivery tracking backend.
