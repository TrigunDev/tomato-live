# Tomato Live — Food Delivery Backend

I built Tomato Live as a food delivery backend focused on reliable order processing, automatic rider assignment, payment verification, restaurant operations, and live delivery tracking.

The project is built with TypeScript, Express, PostgreSQL, Redis, Prisma, and BullMQ. Along with the original hackathon requirements, I implemented additional features including batch delivery, customer order history, restaurant order management, restaurant menu management, customer menu browsing, and customer ratings and reviews.

**Live API:** https://tomato-live-api-x6ea.onrender.com  
**Explore API Endpoints:** https://tomato-live-api-x6ea.onrender.com/docs  
**Check API Health:** https://tomato-live-api-x6ea.onrender.com/health

---

## 1. Tech Stack

| Technology | Purpose |
|---|---|
| TypeScript | Backend development |
| Node.js and Express | REST API |
| PostgreSQL | Main database |
| Prisma ORM | Database access and migrations |
| Redis | Rider location, geospatial search, and real-time events |
| BullMQ | Background dispatch jobs |
| Server-Sent Events | Live order tracking |
| Jest | Automated testing |
| Docker | Local development and deployment |
| Swagger / OpenAPI | API documentation |

---

## 2. Hackathon Requirements

I implemented the following core features as part of the hackathon requirements.

### M1 — Authentication and Roles

- JWT-based authentication.
- Password hashing.
- Role-based access for customers, restaurants, riders, and admins.
- Protected API routes.

Registration currently supports customer accounts. Other roles are handled through the application's existing role-based authorization.

### M2 — Order Management

- Customers can create orders.
- Order creation supports idempotency through the `Idempotency-Key` header.
- Orders follow a controlled status transition system.
- Invalid status transitions are rejected.
- Payment status is checked before an order can move to READY.
- Eligible orders can be cancelled through the existing order status endpoint.

### M3 — Rider Location and Availability

- Rider coordinates are stored using Redis geospatial data.
- Rider activity and last-seen information are maintained.
- Riders who stop sending location updates are marked offline after the configured timeout.
- Rider availability and capacity are considered during dispatch.

### M4 — Automatic Rider Dispatch

- BullMQ processes dispatch jobs in the background.
- Nearby eligible riders are considered for assignment.
- Rider capacity and active workload are checked.
- Database transactions and locking help prevent conflicting assignments.
- Dispatch jobs support retries.
- Offer expiration and dispatch maintenance are handled by the backend.

### M5 — Live Order Tracking

- Customers can track their orders through Server-Sent Events (SSE).
- Redis Pub/Sub distributes order updates.
- Tracking provides order status updates and delivery ETA information.
- Order events are persisted and published for live tracking.

### M6 — Payment Verification

- Payment webhooks are verified using HMAC signatures.
- Timestamp validation helps reject stale webhook requests.
- Duplicate webhook processing is prevented.
- Payment amounts are validated before payment status is updated.
- Orders with invalid or closed states are not accepted for payment processing.

### M7 — AI-Based Customer Support

- I added a support endpoint for customer questions.
- The system uses an optional Groq-compatible AI model for support responses.
- A fallback support mode is available when the AI provider is not configured.
- Support responses use available order context rather than relying only on generic answers.

---

## 3. Additional Features I Implemented

These features go beyond the core hackathon requirements.

### E1 — Batch Delivery

I added batch delivery so a rider can accept multiple eligible orders together.

- Eligible orders can be grouped into a dispatch batch.
- Offers belonging to the same batch share a batch ID.
- Riders can accept a batch through a dedicated API endpoint.
- Batch assignment uses database transactions to help maintain consistency.
- Batch-related cancellation and offer cleanup are handled by the dispatch workflow.

### E2 — Customer Order History

I added a customer order history API so customers can view their previous and active orders.

It supports:

- `status=active` — currently active orders.
- `status=previous` — delivered and cancelled orders.
- `status=all` — all customer orders.
- Pagination using `page` and `limit`.

The API returns order details, restaurant information, item count, payment status, and pagination metadata.

Each customer can access only their own orders.

### E3 — Restaurant Order Management

I added a restaurant order management API so restaurant accounts can view and manage orders assigned to their restaurant.

It supports:

- `status=active` — currently active orders.
- `status=previous` — delivered and cancelled orders.
- `status=all` — all restaurant orders.
- Pagination using `page` and `limit`.
- Customer details in order responses.
- Restaurant-specific order filtering.

Only authenticated restaurant accounts can access this endpoint. Each restaurant can view only its own orders.

Restaurants can also update order statuses through the existing order status endpoint, subject to the order lifecycle and restaurant ownership checks.

### E4 — Restaurant Menu Management

I added a restaurant menu API that lets authenticated restaurant accounts manage their own menu items.

Each menu item includes a name, optional description, price, and availability status.

Only authenticated restaurant accounts can access these endpoints, and each restaurant can manage only its own menu items.

### E5 — Customer Menu Browsing

I added an endpoint that allows authenticated customers to browse a restaurant's available menu items.

The response includes the restaurant's ID and name, along with each available item's ID, name, description, and price.

Unavailable menu items are excluded from the response.

Access is restricted to authenticated customer accounts.

### E6 — Customer Ratings and Reviews

I added a customer ratings and reviews API so customers can rate restaurants after their orders are delivered.

It supports:
- Ratings from 1 to 5 stars.
- Optional review comments.
- One review per order.
- Restaurant review listings with pagination.
- Restaurant average ratings and total review counts.

Only authenticated customers can submit reviews, and customers can review only their own delivered orders.

---

## 4. Order Lifecycle

The order status flow is:

`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`

An order can also be cancelled where the transition rules allow it.

Customers can cancel their own eligible orders. Restaurants and riders can perform their permitted status transitions, subject to role and ownership checks.

The backend also handles related dispatch cleanup when an order is cancelled, including active offers, rider workload adjustments, and affected batch offers.

---

## 5. Database Design

I use PostgreSQL as the primary database and Prisma ORM to manage the schema and migrations.

The main database models include:

| Model | Purpose |
|---|---|
| User | Customer, restaurant, rider, and admin account information |
| Rider | Rider availability, location-related information, and capacity |
| Order | Order details, ownership, status, payment status, and assignment |
| Offer | Rider dispatch offers and their status |
| PaymentEvent | Processed payment webhook records |
| OrderEvent | Persisted order lifecycle and tracking events |
| DispatchBatch | Groups orders for batch delivery |
| MenuItem | Restaurant menu items and availability |
| Review | Customer ratings, comments, and restaurant reviews |

---

## 6. Dispatch and Tracking Design

Order creation does not need to wait for the complete rider assignment process. Instead, the backend queues dispatch work through BullMQ.

During dispatch, the system checks:

- Rider availability.
- Location freshness.
- Distance from the pickup location.
- Rider capacity and active workload.
- Existing assignments and active offers.

Database transactions and row locking help prevent multiple workers from assigning conflicting orders.

Dispatch jobs support retries, and maintenance logic handles expired offers and stale rider availability.

For tracking, the API sends an initial order snapshot and subsequent updates through Server-Sent Events. Redis Pub/Sub distributes real-time events, while order events are also persisted in PostgreSQL.

---

## 7. API Documentation

I maintain the API documentation in the Express application using OpenAPI and Swagger UI.

### Main API Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/auth/register` | Register a customer |
| POST | `/api/auth/login` | Login |
| POST | `/api/orders` | Create an order |
| GET | `/api/orders` | Customer order history |
| GET | `/api/orders/restaurant` | Restaurant order listing |
| GET | `/api/orders/{id}` | Get order details |
| POST | `/api/orders/{id}/status` | Update order status |
| GET | `/api/orders/{id}/track` | Track an order |
| POST | `/api/riders/{id}/location` | Update rider location |
| GET | `/api/riders/{id}/offers` | Get rider offers |
| POST | `/api/riders/{id}/offers/{offerId}/accept` | Accept an offer |
| POST | `/api/riders/{id}/batches/{batchId}/accept` | Accept a batch |
| POST | `/api/menu` | Create a restaurant menu item |
| GET | `/api/menu` | List restaurant menu items |
| PATCH | `/api/menu/{id}` | Update a restaurant menu item |
| GET | `/api/restaurants/{restaurantId}/menu` | Browse available restaurant menu items |
| POST | `/api/reviews` | Submit a restaurant review |
| GET | `/api/restaurants/{restaurantId}/reviews` | List restaurant reviews with pagination |
| GET | `/api/restaurants/{restaurantId}/rating` | Get restaurant average rating and review count |
| POST | `/api/payments/webhook` | Process payment webhook |
| POST | `/api/support/ask` | Ask customer support |
| POST | `/api/eval/actors` | Evaluation actor setup |
| GET | `/health` | Display API availability and system status page |

All protected endpoints require the appropriate authentication and role permissions.

The evaluation endpoint is controlled by the `EVAL_ENABLED` environment setting. Production startup currently rejects enabling it, so evaluation deployment configuration must be handled separately.

---

## 8. Local Setup

### Requirements

- Node.js 22 or later
- npm
- Docker Desktop
- PostgreSQL
- Redis

### Install dependencies

```bash
npm install
```

### Configure environment variables

Create a `.env` file in the project root.

Example local development configuration:

```env
NODE_ENV=development
PORT=3000

DATABASE_URL=postgresql://postgres:postgres@localhost:5432/tomato?schema=public
REDIS_URL=redis://localhost:6379

JWT_SECRET=replace_with_a_secure_secret_at_least_32_characters
WEBHOOK_SECRET=replace_with_a_webhook_secret

EVAL_ENABLED=true
```

Optional AI configuration:

```env
GROQ_API_KEY=
SUPPORT_AI_MODEL=openai/gpt-oss-20b
```

Use your own local database and Redis credentials. Never commit real secrets to GitHub.

`EVAL_ENABLED=true` is intended for local evaluation development. Production startup currently rejects this setting, so keep it disabled in production.

### Start PostgreSQL and Redis

```bash
docker compose up -d
```

### Run database migrations

```bash
npx prisma migrate deploy
```

For local development, use the migration workflow appropriate to your schema changes.

### Start the application

```bash
npm run dev
```

The API runs at:

`http://localhost:3000`

Swagger documentation:

`http://localhost:3000/docs`

Health status page:

`http://localhost:3000/health`

Displays the Tomato Live system status page, including the System Operational indicator and API availability status.

---

## 9. Testing

I use Jest for automated tests.

Run the test suite:

```bash
npm test
```

Run TypeScript checks:

```bash
npx tsc --noEmit
```

Build the project:

```bash
npm run build
```

### Recorded Test Results

The recorded automated test run passed:

- 2 test suites.
- 6 tests.

I also ran a dispatch load test using 100 riders and 200 orders over 120 seconds. All 200 orders were assigned, accepted, and delivered in that test, with no reported assignment conflicts, duplicate assignments, or capacity issues.

These are results from my recorded test runs, not a claim of a production-scale capacity guarantee.

---

## 10. Deployment

I deployed the backend using:

- **Render:** API hosting.
- **Supabase:** PostgreSQL database.
- **Upstash:** Redis.

The Render service runs the API and dispatch worker together.

Production environment variables must be configured in the hosting dashboard. Production startup validates required secrets and rejects weak JWT secrets.

`EVAL_ENABLED=true` is currently rejected by production startup validation. Keep it disabled unless the production configuration is deliberately updated for the evaluation environment.

The free Render service may take some time to respond after periods of inactivity.

---

## 11. AI Usage

I used AI assistance during development for debugging, reviewing implementation approaches, and improving documentation.

I made the implementation and integration decisions, tested the backend, and verified the deployed API.

---

## 12. Project Status

| Area | Status |
|---|---|
| Authentication and roles | Implemented |
| Order management and idempotency | Implemented |
| Order lifecycle and cancellation | Implemented |
| Rider location and availability | Implemented |
| Automatic rider dispatch | Implemented |
| Live order tracking | Implemented |
| Payment webhook verification | Implemented |
| AI customer support | Implemented |
| Batch delivery | Added |
| Customer order history | Added |
| Restaurant order management | Added |
| Restaurant menu management | Added |
| Customer menu browsing | Added |
| Customer Ratings and Reviews | Added |
| Swagger documentation | Updated |
| Visual API health status page | Implemented |
| Backend deployment | Live |
