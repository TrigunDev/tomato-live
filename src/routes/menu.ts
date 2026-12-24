import { Router } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/db';
import { authenticate, allow } from '../middleware/auth';
import { Role } from '@prisma/client';

const router = Router();

router.use(authenticate);
router.use(allow(Role.RESTAURANT));

const createMenuItemSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  price: z.number().positive().max(9999999.99)
});

const updateMenuItemSchema = createMenuItemSchema.partial().extend({
  isAvailable: z.boolean().optional()
});

// Create a menu item for the authenticated restaurant.
router.post('/', async (req, res, next) => {
  try {
    const input = createMenuItemSchema.parse(req.body);

    const item = await prisma.menuItem.create({
      data: {
        restaurantId: req.user!.sub,
        name: input.name,
        description: input.description,
        price: new Prisma.Decimal(input.price)
      }
    });

    res.status(201).json({
      id: item.id,
      name: item.name,
      description: item.description,
      price: Number(item.price),
      is_available: item.isAvailable,
      created_at: item.createdAt
    });
  } catch (error) {
    next(error);
  }
});

// List menu items belonging to the authenticated restaurant.
router.get('/', async (req, res, next) => {
  try {
    const items = await prisma.menuItem.findMany({
      where: { restaurantId: req.user!.sub },
      orderBy: { createdAt: 'desc' }
    });

    res.json({
      items: items.map(item => ({
        id: item.id,
        name: item.name,
        description: item.description,
        price: Number(item.price),
        is_available: item.isAvailable,
        created_at: item.createdAt,
        updated_at: item.updatedAt
      })),
      total: items.length
    });
  } catch (error) {
    next(error);
  }
});

// Update an item only if it belongs to the authenticated restaurant.
router.patch('/:id', async (req, res, next) => {
  try {
    const input = updateMenuItemSchema.parse(req.body);

    if (Object.keys(input).length === 0) {
      return res.status(400).json({
        error: 'At least one field must be provided'
      });
    }

    const result = await prisma.menuItem.updateMany({
      where: {
        id: req.params.id,
        restaurantId: req.user!.sub
      },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.description !== undefined && { description: input.description }),
        ...(input.price !== undefined && { price: new Prisma.Decimal(input.price) }),
        ...(input.isAvailable !== undefined && { isAvailable: input.isAvailable })
      }
    });

    if (result.count === 0) {
      return res.status(404).json({ error: 'Menu item not found' });
    }

    const item = await prisma.menuItem.findFirst({
      where: {
        id: req.params.id,
        restaurantId: req.user!.sub
      }
    });

    res.json({
      id: item!.id,
      name: item!.name,
      description: item!.description,
      price: Number(item!.price),
      is_available: item!.isAvailable,
      updated_at: item!.updatedAt
    });
  } catch (error) {
    next(error);
  }
});

export default router;

