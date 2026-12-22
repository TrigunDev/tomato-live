import {
  PrismaClient,
  Role,
  PaymentStatus,
  OrderStatus
} from '@prisma/client';
import { signToken } from './lib/auth';
import { saveRiderLocation } from './services/locations';
import { enqueueDispatch } from './lib/queue';

const prisma = new PrismaClient();
const API = process.env.API_BASE_URL ?? 'http://localhost:3000';
const center = { lat: 15.3647, lng: 75.124 };
const DURATION_MS = 120_000;

type RiderActor = {
  id: string;
  token: string;
};

async function post(path: string, token: string, body?: unknown) {
  const response = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body ?? {})
  });

  const text = await response.text();
  let data: any;

  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  return { status: response.status, data };
}

async function main() {
  const started = Date.now();
  const restaurant = await prisma.user.create({
    data: { role: Role.RESTAURANT, name: 'acceptance-loadtest-restaurant' }
  });

  const customers = await Promise.all(
    Array.from({ length: 200 }, (_, i) =>
      prisma.user.create({
        data: {
          role: Role.CUSTOMER,
          name: `acceptance-loadtest-customer-${Date.now()}-${i}`
        }
      })
    )
  );

  const actors: RiderActor[] = await Promise.all(
    Array.from({ length: 100 }, async (_, i) => {
      const user = await prisma.user.create({
        data: {
          role: Role.RIDER,
          name: `acceptance-loadtest-rider-${Date.now()}-${i}`
        }
      });

      const rider = await prisma.rider.create({
        data: {
          userId: user.id,
          capacity: 2,
          activeLoad: 0,
          isActive: true,
          lastSeenAt: new Date()
        }
      });

      await saveRiderLocation(
        rider.id,
        center.lat + (Math.random() - 0.5) * 0.02,
        center.lng + (Math.random() - 0.5) * 0.02
      );

      return {
        id: rider.id,
        token: signToken({ sub: user.id, role: Role.RIDER })
      };
    })
  );

  const orders = await Promise.all(
    customers.map((customer, i) =>
      prisma.order.create({
        data: {
          customerId: customer.id,
          restaurantId: restaurant.id,
          total: 149,
          pickupLat: center.lat + (Math.random() - 0.5) * 0.01,
          pickupLng: center.lng + (Math.random() - 0.5) * 0.01,
          dropoffLat: center.lat + 0.01,
          dropoffLng: center.lng + 0.01,
          itemCount: 1,
          idempotencyKey: `acceptance-loadtest-${Date.now()}-${i}`,
          paymentStatus: PaymentStatus.PAID,
          status: OrderStatus.READY
        }
      })
    )
  );

  const orderIds = orders.map(order => order.id);
  const riderIds = actors.map(actor => actor.id);
  const tokenByRider = new Map(actors.map(actor => [actor.id, actor.token]));

  console.log('Created 100 riders (capacity 2) and 200 READY orders.');

  await Promise.all(orderIds.map(id => enqueueDispatch(id)));

  let acceptedOffers = 0;
  let completedDeliveries = 0;
  let failedTransitions = 0;
  let apiConflicts = 0;

  const processing = new Set<string>();
  const processed = new Set<string>();

  async function processOffer(offer: {
    id: string;
    orderId: string;
    riderId: string;
  }) {
    if (processing.has(offer.id) || processed.has(offer.id)) return;

    processing.add(offer.id);

    try {
      const token = tokenByRider.get(offer.riderId);
      if (!token) return;

      const accepted = await post(
        `/api/riders/${offer.riderId}/offers/${offer.id}/accept`,
        token
      );

      if (accepted.status === 409) {
        apiConflicts++;
        processed.add(offer.id);
        return;
      }

      if (accepted.status !== 200) {
        console.error('Offer acceptance failed:', accepted.status, accepted.data);
        return;
      }

      acceptedOffers++;
      processed.add(offer.id);

      const pickedUp = await post(
        `/api/orders/${offer.orderId}/status`,
        token,
        { status: 'PICKED_UP' }
      );

      if (pickedUp.status !== 200) {
        failedTransitions++;
        console.error('PICKED_UP failed:', pickedUp.status, pickedUp.data);
        return;
      }

      const delivered = await post(
        `/api/orders/${offer.orderId}/status`,
        token,
        { status: 'DELIVERED' }
      );

      if (delivered.status !== 200) {
        failedTransitions++;
        console.error('DELIVERED failed:', delivered.status, delivered.data);
        return;
      }

      completedDeliveries++;
    } catch (error) {
      console.error('Offer processing error:', error);
    } finally {
      processing.delete(offer.id);
    }
  }

  let lastDispatchRefresh = 0;
  let lastRiderMovement = 0;

  while (Date.now() - started < DURATION_MS) {
    if (Date.now() - lastRiderMovement >= 5000) {
      lastRiderMovement = Date.now();
      const elapsedSeconds = (Date.now() - started) / 1000;

      await Promise.all(actors.map(async (actor, index) => {
        const angle = elapsedSeconds * 0.08 + index * (Math.PI * 2 / actors.length);
        const radius = 0.003 + (index % 10) * 0.0002;
        const lat = center.lat + Math.sin(angle) * radius;
        const lng = center.lng + Math.cos(angle) * radius;

        await saveRiderLocation(actor.id, lat, lng);
        await prisma.rider.update({
          where: { id: actor.id },
          data: { lastSeenAt: new Date(), isActive: true }
        });
      }));
    }
    const pending = await prisma.offer.findMany({
      where: {
        riderId: { in: riderIds },
        status: 'PENDING',
        expiresAt: { gt: new Date() }
      },
      select: {
        id: true,
        orderId: true,
        riderId: true
      },
      take: 200
    });

    await Promise.all(pending.map(processOffer));

    // Re-enqueue unassigned orders after riders complete deliveries.
    if (Date.now() - lastDispatchRefresh >= 1000) {
      lastDispatchRefresh = Date.now();

      const waiting = await prisma.order.findMany({
        where: {
          id: { in: orderIds },
          status: 'READY',
          riderId: null,
          activeOfferId: null
        },
        select: { id: true },
        take: 100
      });

      await Promise.all(waiting.map(order => enqueueDispatch(order.id)));
    }

    await new Promise(resolve => setTimeout(resolve, 250));
  }

  // Allow already accepted deliveries to finish.
  while (processing.size > 0 && Date.now() - started < DURATION_MS + 15000) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }

  const results = await prisma.order.findMany({
    where: { id: { in: orderIds } },
    include: {
      offers: true,
      events: true
    }
  });

  const riderResults = await prisma.rider.findMany({
    where: { id: { in: riderIds } }
  });

  const assignmentEvents = results.flatMap(order =>
    order.events.filter(event => event.type === 'rider.assigned')
  );

  const duplicateAssignmentOrders = results.filter(order =>
    order.events.filter(event => event.type === 'rider.assigned').length > 1
  );

  const assignedOrders = results.filter(order => order.riderId !== null);
  const deliveredOrders = results.filter(
    order => order.status === OrderStatus.DELIVERED
  );

  const eventCounts = results.flatMap(order => order.events)
    .reduce((acc, event) => {
      acc[event.type] = (acc[event.type] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

  console.log('\n========== ACCEPTANCE LOAD TEST RESULTS ==========');
  console.log(JSON.stringify({
    durationSeconds: Math.round((Date.now() - started) / 1000),
    ridersCreated: actors.length,
    riderCapacity: 2,
    maximumConcurrentCapacity: actors.length * 2,
    ordersCreated: orders.length,
    assignedOrders: assignedOrders.length,
    acceptedOffers,
    assignmentEvents: assignmentEvents.length,
    deliveredOrders: deliveredOrders.length,
    failedTransitions,
    apiConflicts,
    duplicateAssignmentOrders: duplicateAssignmentOrders.length,
    ridersAtCapacity: riderResults.filter(
      rider => rider.activeLoad >= rider.capacity
    ).length,
    totalActiveLoad: riderResults.reduce(
      (sum, rider) => sum + rider.activeLoad, 0
    ),
    eventCounts
  }, null, 2));
}

main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
