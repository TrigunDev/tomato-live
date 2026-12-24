
import { Router } from 'express';
import { z } from 'zod';
import { OrderStatus, PaymentStatus, Role, Prisma } from '@prisma/client';
import { prisma } from '../lib/db';
import { authenticate, allow } from '../middleware/auth';
import { HttpError } from '../lib/errors';
import { enqueueDispatch } from '../lib/queue';
import { publishOrderEvent } from '../services/events';
import { canTransition } from '../services/order-state';

const router = Router();
router.use(authenticate);

// Create order
router.post('/', allow(Role.CUSTOMER), async (req, res, next) => {
  try {
    const key = req.header('Idempotency-Key');

    if (!key || key.length > 200) {
      throw new HttpError(
        400,
        'A valid Idempotency-Key header is required',
        'VALIDATION_ERROR'
      );
    }

    const orderSchema = z.object({
      restaurant_id: z.string().uuid(),
      total: z.number().positive(),
      pickup: z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      }),
      dropoff: z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      }),
      item_count: z.number().int().positive().default(1),
    });

    const b = orderSchema.parse(req.body);

    const existing = await prisma.order.findUnique({
      where: {
        customerId_idempotencyKey: {
          customerId: req.user!.sub,
          idempotencyKey: key,
        },
      },
    });

    if (existing) {
      return res.status(200).json({
        id: existing.id,
        status: existing.status,
        total: Number(existing.total),
      });
    }

    const restaurant = await prisma.user.findFirst({
      where: {
        id: b.restaurant_id,
        role: Role.RESTAURANT,
      },
    });

    if (!restaurant) {
      throw new HttpError(400, 'Restaurant not found', 'INVALID_RESTAURANT');
    }

    let order: Awaited<ReturnType<typeof prisma.order.create>>;

    try {
      order = await prisma.order.create({
        data: {
          customerId: req.user!.sub,
          restaurantId: b.restaurant_id,
          total: new Prisma.Decimal(b.total),
          pickupLat: b.pickup.lat,
          pickupLng: b.pickup.lng,
          dropoffLat: b.dropoff.lat,
          dropoffLng: b.dropoff.lng,
          itemCount: b.item_count,
          idempotencyKey: key,
        },
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        const duplicate = await prisma.order.findUnique({
          where: {
            customerId_idempotencyKey: {
              customerId: req.user!.sub,
              idempotencyKey: key,
            },
          },
        });

        if (duplicate) {
          return res.status(200).json({
            id: duplicate.id,
            status: duplicate.status,
            total: Number(duplicate.total),
          });
        }
      }

      throw err;
    }

    res.status(201).json({
      id: order.id,
      status: order.status,
      total: Number(order.total),
      payment_status: order.paymentStatus,
    });
  } catch (e) {
    next(e);
  }
});

// Customer order history with filtering and pagination
router.get('/', allow(Role.CUSTOMER), async (req, res, next) => {
  try {
    const querySchema = z.object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(50).default(10),
      status: z.enum(['active', 'previous', 'all']).default('all'),
    });

    const { page, limit, status } = querySchema.parse(req.query);

    const statusFilter: Prisma.OrderWhereInput =
      status === 'active'
        ? {
            status: {
              in: [
                OrderStatus.PLACED,
                OrderStatus.ACCEPTED,
                OrderStatus.READY,
                OrderStatus.PICKED_UP,
              ],
            },
          }
        : status === 'previous'
          ? {
              status: {
                in: [
                  OrderStatus.DELIVERED,
                  OrderStatus.CANCELLED,
                ],
              },
            }
          : {};

    const where: Prisma.OrderWhereInput = {
      customerId: req.user!.sub,
      ...statusFilter,
    };

    const [orders, total] = await prisma.$transaction([
      prisma.order.findMany({
        where,
        orderBy: {
          createdAt: 'desc',
        },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          restaurant: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      }),
      prisma.order.count({ where }),
    ]);

    res.json({
      orders: orders.map((order) => ({
        id: order.id,
        status: order.status,
        total: Number(order.total),
        payment_status: order.paymentStatus,
        item_count: order.itemCount,
        restaurant: order.restaurant,
        created_at: order.createdAt,
        updated_at: order.updatedAt,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page * limit < total,
        hasPreviousPage: page > 1,
      },
    });
  } catch (e) {
    next(e);
  }
});


// Restaurant order management with filtering and pagination
router.get('/restaurant', allow(Role.RESTAURANT), async (req, res, next) => {
  try {
    const querySchema = z.object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(50).default(10),
      status: z.enum(['active', 'previous', 'all']).default('all'),
    });

    const { page, limit, status } = querySchema.parse(req.query);

    const statusFilter: Prisma.OrderWhereInput =
      status === 'active'
        ? {
            status: {
              in: [
                OrderStatus.PLACED,
                OrderStatus.ACCEPTED,
                OrderStatus.READY,
                OrderStatus.PICKED_UP,
              ],
            },
          }
        : status === 'previous'
          ? {
              status: {
                in: [
                  OrderStatus.DELIVERED,
                  OrderStatus.CANCELLED,
                ],
              },
            }
          : {};

    const where: Prisma.OrderWhereInput = {
      restaurantId: req.user!.sub,
      ...statusFilter,
    };

    const [orders, total] = await prisma.$transaction([
      prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          customer: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      }),
      prisma.order.count({ where }),
    ]);

    res.json({
      orders: orders.map((order) => ({
        id: order.id,
        status: order.status,
        total: Number(order.total),
        payment_status: order.paymentStatus,
        item_count: order.itemCount,
        customer: order.customer,
        created_at: order.createdAt,
        updated_at: order.updatedAt,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page * limit < total,
        hasPreviousPage: page > 1,
      },
    });
  } catch (e) {
    next(e);
  }
});
// Update order status
router.post('/:id/status', async (req, res, next) => {
  try {
    const b = z.object({
      status: z.nativeEnum(OrderStatus),
    }).parse(req.body);

    const current = await prisma.order.findUnique({
      where: { id: req.params.id },
    });

    if (!current) {
      throw new HttpError(404, 'Order not found', 'NOT_FOUND');
    }

    if (!canTransition(current.status, b.status)) {
      throw new HttpError(
        409,
        `Illegal transition ${current.status} -> ${b.status}`,
        'ILLEGAL_TRANSITION'
      );
    }

    if (
      b.status === 'READY' &&
      current.paymentStatus !== PaymentStatus.PAID
    ) {
      throw new HttpError(
        409,
        'Order cannot be prepared before payment succeeds',
        'PAYMENT_REQUIRED'
      );
    }

    if (
      req.user!.role === Role.RESTAURANT &&
      (
        current.restaurantId !== req.user!.sub ||
        !['ACCEPTED', 'READY'].includes(b.status)
      )
    ) {
      throw new HttpError(
        403,
        'Restaurant may only accept or mark its own order READY',
        'FORBIDDEN'
      );
    }

    if (req.user!.role === Role.RIDER) {
      const rider = await prisma.rider.findUnique({
        where: { userId: req.user!.sub },
      });

      if (
        !rider ||
        current.riderId !== rider.id ||
        !['PICKED_UP', 'DELIVERED'].includes(b.status)
      ) {
        throw new HttpError(
          403,
          'Rider may only update an assigned order to PICKED_UP or DELIVERED',
          'FORBIDDEN'
        );
      }
    }

    if (req.user!.role === Role.CUSTOMER) {
      if (
        current.customerId !== req.user!.sub ||
        b.status !== 'CANCELLED'
      ) {
        throw new HttpError(
          403,
          'Customer may only cancel their own order',
          'FORBIDDEN'
        );
      }
    }

    if (
      ![
        Role.CUSTOMER,
        Role.RESTAURANT,
        Role.RIDER,
        Role.ADMIN,
      ].includes(req.user!.role)
    ) {
      throw new HttpError(
        403,
        'Role cannot change order status',
        'FORBIDDEN'
      );
    }

    const outcome = await prisma.$transaction(async (tx) => {
      const initial = await tx.order.findUnique({
        where: { id: current.id },
      });

      if (!initial) {
        throw new HttpError(404, 'Order not found', 'NOT_FOUND');
      }

      const initialOffer = initial.activeOfferId
        ? await tx.offer.findUnique({
            where: { id: initial.activeOfferId },
          })
        : null;

      let batchOrders: string[] = [];

      if (
        b.status === 'CANCELLED' &&
        initialOffer?.dispatchBatchId
      ) {
        await tx.$queryRaw`
          SELECT id FROM "DispatchBatch"
          WHERE id = ${initialOffer.dispatchBatchId}
          FOR UPDATE
        `;

        const batch = await tx.dispatchBatch.findUnique({
          where: { id: initialOffer.dispatchBatchId },
          include: { offers: true },
        });

        if (batch) {
          batchOrders = batch.offers
            .filter((o) => o.status === 'PENDING')
            .map((o) => o.orderId);
        }
      }

      const ids = [...new Set([current.id, ...batchOrders])].sort();

      for (const id of ids) {
        await tx.$queryRaw`
          SELECT id FROM "Order"
          WHERE id = ${id}
          FOR UPDATE
        `;
      }

      const locked = await tx.order.findUnique({
        where: { id: current.id },
      });

      if (!locked || locked.status !== current.status) {
        throw new HttpError(
          409,
          'Order changed concurrently',
          'CONFLICT'
        );
      }

      const result = await tx.order.updateMany({
        where: {
          id: locked.id,
          status: locked.status,
        },
        data: {
          status: b.status,
        },
      });

      if (!result.count) {
        throw new HttpError(
          409,
          'Order changed concurrently',
          'CONFLICT'
        );
      }

      let redispatchIds: string[] = [];

      if (b.status === 'CANCELLED' && locked.riderId) {
        await tx.rider.update({
          where: { id: locked.riderId },
          data: {
            activeLoad: { decrement: 1 },
          },
        });
      }

      if (b.status === 'CANCELLED' && locked.activeOfferId) {
        const offer = await tx.offer.findUnique({
          where: { id: locked.activeOfferId },
        });

        if (
          offer?.status === 'PENDING' &&
          offer.dispatchBatchId
        ) {
          const batchOffers = await tx.offer.findMany({
            where: {
              dispatchBatchId: offer.dispatchBatchId,
              status: 'PENDING',
            },
          });

          const offerIds = batchOffers.map((o) => o.id);
          const orderIds = batchOffers.map((o) => o.orderId);

          if (offerIds.length) {
            await tx.offer.updateMany({
              where: {
                id: { in: offerIds },
                status: 'PENDING',
              },
              data: {
                status: 'EXPIRED',
                respondedAt: new Date(),
              },
            });

            await tx.rider.update({
              where: { id: offer.riderId },
              data: {
                activeLoad: { decrement: offerIds.length },
              },
            });

            await tx.order.updateMany({
              where: {
                id: { in: orderIds },
                activeOfferId: { in: offerIds },
              },
              data: {
                activeOfferId: null,
              },
            });

            redispatchIds = orderIds.filter(
              (id) => id !== locked.id
            );
          }
        } else if (offer?.status === 'PENDING') {
          await tx.offer.update({
            where: { id: offer.id },
            data: {
              status: 'EXPIRED',
              respondedAt: new Date(),
            },
          });

          await tx.rider.update({
            where: { id: offer.riderId },
            data: {
              activeLoad: { decrement: 1 },
            },
          });

          await tx.order.update({
            where: { id: locked.id },
            data: { activeOfferId: null },
          });
        } else {
          await tx.order.update({
            where: { id: locked.id },
            data: { activeOfferId: null },
          });
        }
      }

      if (b.status === 'DELIVERED' && locked.riderId) {
        await tx.rider.update({
          where: { id: locked.riderId },
          data: {
            activeLoad: { decrement: 1 },
          },
        });
      }

      return {
        order: await tx.order.findUniqueOrThrow({
          where: { id: locked.id },
        }),
        redispatchIds,
      };
    });

    const updated = outcome.order;

    for (const orderId of outcome.redispatchIds) {
      await enqueueDispatch(orderId);
    }

    await publishOrderEvent(
      updated.id,
      'order.status.changed',
      { status: updated.status }
    );

    if (updated.status === 'READY') {
      await enqueueDispatch(updated.id);
    }

    res.json({
      id: updated.id,
      status: updated.status,
      total: Number(updated.total),
    });
  } catch (e) {
    next(e);
  }
});

// Get individual order
router.get('/:id', async (req, res, next) => {
  try {
    const order = await prisma.order.findUnique({
      where: { id: req.params.id },
      include: {
        rider: {
          include: { user: true },
        },
        events: {
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
      },
    });

    if (!order) {
      throw new HttpError(404, 'Order not found', 'NOT_FOUND');
    }

    if (
      req.user!.role === Role.CUSTOMER &&
      order.customerId !== req.user!.sub
    ) {
      throw new HttpError(403, 'Forbidden', 'FORBIDDEN');
    }

    if (
      req.user!.role === Role.RESTAURANT &&
      order.restaurantId !== req.user!.sub
    ) {
      throw new HttpError(403, 'Forbidden', 'FORBIDDEN');
    }

    if (req.user!.role === Role.RIDER) {
      const rider = await prisma.rider.findUnique({
        where: { userId: req.user!.sub },
      });

      if (!rider || order.riderId !== rider.id) {
        throw new HttpError(403, 'Forbidden', 'FORBIDDEN');
      }
    }

    res.json({
      id: order.id,
      status: order.status,
      total: Number(order.total),
      payment_status: order.paymentStatus,
      rider: order.rider
        ? {
            id: order.rider.id,
            name: order.rider.user.name,
          }
        : null,
      events: order.events,
    });
  } catch (e) {
    next(e);
  }
});

export default router;
