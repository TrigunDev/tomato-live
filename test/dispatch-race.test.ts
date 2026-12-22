import { randomUUID } from 'crypto';
import request from 'supertest';
import {
  OfferStatus,
  OrderStatus,
  PaymentStatus,
  Role
} from '@prisma/client';

import app from '../src/app';
import { signToken } from '../src/lib/auth';
import { prisma } from '../src/lib/db';
import { redis, geoKey } from '../src/lib/redis';
import { saveRiderLocation } from '../src/services/locations';
import { dispatchOrder } from '../src/services/dispatch';

const createdUserIds: string[] = [];
const createdOrderIds: string[] = [];
const createdRiderIds: string[] = [];
let scenarioIndex = 0;

async function createUser(role: Role) {
  const user = await prisma.user.create({
    data: {
      role,
      email: `${randomUUID()}@dispatch-race.test`,
      name: `Dispatch race ${role}`
    }
  });

  createdUserIds.push(user.id);
  return user;
}

async function createScenario(capacity = 2, orderCount = 1) {
  const customer = await createUser(Role.CUSTOMER);
  const restaurant = await createUser(Role.RESTAURANT);
  const riderUser = await createUser(Role.RIDER);

  const rider = await prisma.rider.create({
    data: {
      userId: riderUser.id,
      capacity,
      activeLoad: 0,
      isActive: true,
      lastSeenAt: new Date()
    }
  });

  createdRiderIds.push(rider.id);

  // Use an isolated geographic area to avoid unrelated local riders.
  const pickupLat = -80 + Math.random() * 160;
  const pickupLng = -170 + Math.random() * 340;

  await saveRiderLocation(rider.id, pickupLat, pickupLng);

  const orders = [];

  for (let i = 0; i < orderCount; i++) {
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        status: OrderStatus.READY,
        paymentStatus: PaymentStatus.PAID,
        total: 25,
        pickupLat,
        pickupLng,
        dropoffLat: pickupLat + 0.01,
        dropoffLng: pickupLng + 0.01,
        itemCount: 1,
        idempotencyKey: randomUUID()
      }
    });

    createdOrderIds.push(order.id);
    orders.push(order);
  }

  return { customer, restaurant, riderUser, rider, orders };
}

afterAll(async () => {
  try {
    if (createdOrderIds.length) {
      await prisma.order.deleteMany({
        where: { id: { in: createdOrderIds } }
      });
    }

    if (createdRiderIds.length) {
      await redis.zrem(geoKey, ...createdRiderIds);

      for (const riderId of createdRiderIds) {
        await redis.del(
          `tomato:rider:${riderId}:location`,
          `tomato:rider:${riderId}:heartbeat`
        );
      }
    }

    if (createdUserIds.length) {
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } }
      });
    }
  } finally {
    await prisma.$disconnect();
    await redis.quit();
  }
});

describe('Dispatch concurrency integration tests', () => {
  jest.setTimeout(30000);

  it('creates only one active offer when the same order is dispatched concurrently', async () => {
    const { rider, orders } = await createScenario(2, 1);
    const order = orders[0];

    await Promise.all([
      dispatchOrder(order.id),
      dispatchOrder(order.id)
    ]);

    const offers = await prisma.offer.findMany({
      where: {
        orderId: order.id,
        status: OfferStatus.PENDING
      }
    });

    const updatedOrder = await prisma.order.findUniqueOrThrow({
      where: { id: order.id }
    });

    const updatedRider = await prisma.rider.findUniqueOrThrow({
      where: { id: rider.id }
    });

    expect(offers).toHaveLength(1);
    expect(updatedOrder.activeOfferId).toBe(offers[0].id);
    expect(updatedRider.activeLoad).toBe(1);
  });

  it('never exceeds rider capacity when separate orders compete concurrently', async () => {
    const { rider, orders } = await createScenario(1, 2);

    await Promise.all(
      orders.map(order => dispatchOrder(order.id))
    );

    const pendingOffers = await prisma.offer.findMany({
      where: {
        orderId: { in: orders.map(order => order.id) },
        status: OfferStatus.PENDING
      }
    });

    const updatedRider = await prisma.rider.findUniqueOrThrow({
      where: { id: rider.id }
    });

    const updatedOrders = await prisma.order.findMany({
      where: { id: { in: orders.map(order => order.id) } }
    });

    expect(pendingOffers).toHaveLength(1);
    expect(updatedRider.activeLoad).toBeLessThanOrEqual(1);
    expect(updatedRider.activeLoad).toBe(1);

    expect(
      updatedOrders.filter(order => order.activeOfferId !== null)
    ).toHaveLength(1);
  });

  it('allows only one successful acceptance of the same offer', async () => {
    const { riderUser, rider, orders } = await createScenario(2, 1);
    const order = orders[0];

    const offer = await prisma.offer.create({
      data: {
        orderId: order.id,
        riderId: rider.id,
        expiresAt: new Date(Date.now() + 60000)
      }
    });

    await prisma.rider.update({
      where: { id: rider.id },
      data: { activeLoad: 1 }
    });

    await prisma.order.update({
      where: { id: order.id },
      data: { activeOfferId: offer.id }
    });

    const token = signToken({
      sub: riderUser.id,
      role: Role.RIDER
    });

    const url = `/api/riders/${rider.id}/offers/${offer.id}/accept`;

    const responses = await Promise.all([
      request(app).post(url).set('Authorization', `Bearer ${token}`),
      request(app).post(url).set('Authorization', `Bearer ${token}`)
    ]);

    expect(responses.map(response => response.status).sort()).toEqual([
      200,
      409
    ]);

    const updatedOrder = await prisma.order.findUniqueOrThrow({
      where: { id: order.id }
    });

    const updatedOffer = await prisma.offer.findUniqueOrThrow({
      where: { id: offer.id }
    });

    expect(updatedOrder.riderId).toBe(rider.id);
    expect(updatedOrder.activeOfferId).toBeNull();
    expect(updatedOffer.status).toBe(OfferStatus.ACCEPTED);
  });
});




