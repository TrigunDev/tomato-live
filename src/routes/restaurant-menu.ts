import { Router } from 'express';
import { Role } from '@prisma/client';
import { prisma } from '../lib/db';
import { authenticate, allow } from '../middleware/auth';

const router = Router();

router.use(authenticate);
router.use(allow(Role.CUSTOMER));

// List available menu items for a restaurant.
router.get('/:restaurantId/menu', async (req, res, next) => {
  try {
    const restaurant = await prisma.user.findFirst({
      where: {
        id: req.params.restaurantId,
        role: Role.RESTAURANT
      },
      select: {
        id: true,
        name: true
      }
    });

    if (!restaurant) {
      return res.status(404).json({ error: 'Restaurant not found' });
    }

    const items = await prisma.menuItem.findMany({
      where: {
        restaurantId: restaurant.id,
        isAvailable: true
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        description: true,
        price: true
      }
    });

    res.json({
      restaurant: {
        id: restaurant.id,
        name: restaurant.name
      },
      items: items.map(item => ({
        id: item.id,
        name: item.name,
        description: item.description,
        price: Number(item.price)
      })),
      total: items.length
    });
  } catch (error) {
    next(error);
  }
});

export default router;
