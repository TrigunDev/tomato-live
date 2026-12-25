import { Router } from 'express';
import { z } from 'zod';
import { OrderStatus, Role } from '@prisma/client';
import { prisma } from '../lib/db';
import { authenticate, allow } from '../middleware/auth';

const router = Router();


// Submit a review for a delivered order.
router.post('/reviews', authenticate, allow(Role.CUSTOMER), async (req, res, next) => {
  try {
    const schema = z.object({
      order_id: z.string().uuid(),
      rating: z.number().int().min(1).max(5),
      comment: z.string().trim().max(1000).optional()
    });

    const body = schema.parse(req.body);

    const order = await prisma.order.findFirst({
      where: {
        id: body.order_id,
        customerId: req.user!.sub
      },
      select: {
        id: true,
        restaurantId: true,
        status: true
      }
    });

    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    if (order.status !== OrderStatus.DELIVERED) {
      return res.status(400).json({
        error: 'Only delivered orders can be reviewed'
      });
    }

    try {
      const review = await prisma.review.create({
        data: {
          orderId: order.id,
          customerId: req.user!.sub,
          restaurantId: order.restaurantId,
          rating: body.rating,
          comment: body.comment || null
        }
      });

      return res.status(201).json({
        message: 'Review submitted successfully',
        review
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        return res.status(409).json({
          error: 'This order has already been reviewed'
        });
      }
      throw error;
    }
  } catch (error) {
    next(error);
  }
});

// List restaurant reviews with pagination.
router.get('/restaurants/:restaurantId/reviews', authenticate, allow(Role.CUSTOMER), async (req, res, next) => {
  try {
    const restaurant = await prisma.user.findFirst({
      where: {
        id: req.params.restaurantId,
        role: Role.RESTAURANT
      },
      select: { id: true, name: true }
    });

    if (!restaurant) {
      return res.status(404).json({ error: 'Restaurant not found' });
    }

    const pagination = z.object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(50).default(10)
    }).parse(req.query);

    const skip = (pagination.page - 1) * pagination.limit;

    const [reviews, total] = await Promise.all([
      prisma.review.findMany({
        where: { restaurantId: restaurant.id },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pagination.limit,
        select: {
          id: true,
          rating: true,
          comment: true,
          createdAt: true,
          customer: {
            select: { name: true }
          }
        }
      }),
      prisma.review.count({
        where: { restaurantId: restaurant.id }
      })
    ]);

    return res.json({
      restaurant,
      reviews,
      pagination: {
        page: pagination.page,
        limit: pagination.limit,
        total,
        total_pages: Math.ceil(total / pagination.limit)
      }
    });
  } catch (error) {
    next(error);
  }
});

// Get restaurant average rating and review count.
router.get('/restaurants/:restaurantId/rating', authenticate, allow(Role.CUSTOMER), async (req, res, next) => {
  try {
    const restaurant = await prisma.user.findFirst({
      where: {
        id: req.params.restaurantId,
        role: Role.RESTAURANT
      },
      select: { id: true, name: true }
    });

    if (!restaurant) {
      return res.status(404).json({ error: 'Restaurant not found' });
    }

    const result = await prisma.review.aggregate({
      where: { restaurantId: restaurant.id },
      _avg: { rating: true },
      _count: { _all: true }
    });

    return res.json({
      restaurant,
      average_rating: result._avg.rating
        ? Number(result._avg.rating.toFixed(1))
        : null,
      review_count: result._count._all
    });
  } catch (error) {
    next(error);
  }
});

export default router;



