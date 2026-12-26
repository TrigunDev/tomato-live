import express from 'express';
import { randomBytes } from 'node:crypto';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';

import auth from './routes/auth';
import orders from './routes/orders';
import reviews from './routes/reviews';
import menu from './routes/menu';
import restaurantMenu from './routes/restaurant-menu';
import riders from './routes/riders';
import payments from './routes/payments';
import support from './routes/support';
import evalRoutes from './routes/eval';
import tracking from './routes/tracking';
import { errorBody, HttpError } from './lib/errors';
import { prisma } from './lib/db';
import { redis } from './lib/redis';

const app = express();

app.use((req, res, next) => {
  const nonce = randomBytes(16).toString('base64');
  res.locals.cspNonce = nonce;
  res.setHeader('X-CSP-Nonce', nonce);
  next();
});

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      scriptSrc: ["'self'", (_req, res) => "'nonce-" + res.getHeader('X-CSP-Nonce') + "'"]
    }
  }
}));
app.use(cors());

const generalLimiter = rateLimit({
  windowMs: 60_000,
  limit: 1200,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many API requests. Please retry later.'
    }
  }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: 'AUTH_RATE_LIMITED',
      message: 'Too many authentication attempts. Please retry later.'
    }
  }
});

const webhookLimiter = rateLimit({
  windowMs: 60_000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false
});

app.use(express.json({
  verify: (req: any, _res, buf) => {
    req.rawBody = Buffer.from(buf);
  }
}));

const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description: 'Food delivery API with JWT authentication, idempotent orders, Redis-based rider dispatch, SSE tracking and signed payment webhooks.'
  },
  servers: [{ url: '/api' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT'
      }
    },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
              details: { type: 'object' }
            },
            required: ['code', 'message']
          }
        }
      },
      Coordinates: {
        type: 'object',
        properties: {
          lat: { type: 'number', minimum: -90, maximum: 90 },
          lng: { type: 'number', minimum: -180, maximum: 180 }
        },
        required: ['lat', 'lng']
      },
      OrderStatus: {
        type: 'string',
        enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']
      }
    }
  },
  paths: {
    '/health/status': {
      get: {
        summary: 'Check API, database and Redis health',
        description: 'Returns live system dependency status.',
        security: [],
        responses: {
          '200': {
            description: 'All services are healthy',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'healthy' },
                    timestamp: { type: 'string', format: 'date-time' },
                    services: {
                      type: 'object',
                      properties: {
                        api: { type: 'string', example: 'up' },
                        database: { type: 'string', example: 'up' },
                        redis: { type: 'string', example: 'up' }
                      }
                    }
                  }
                }
              }
            }
          },
          '503': { description: 'One or more dependencies are unavailable' }
        }
      }
    },
    '/auth/register': {
      post: {
        summary: 'Register a customer account',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password', 'name'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8, maxLength: 128 },
                  name: { type: 'string', minLength: 1 },
                  role: { type: 'string', enum: ['CUSTOMER'], default: 'CUSTOMER' }
                }
              }
            }
          }
        },
        responses: {
          '201': { description: 'Customer registered and JWT issued' },
          '400': { description: 'Validation error' },
          '409': { description: 'Email already registered' }
        }
      }
    },
    '/auth/login': {
      post: {
        summary: 'Login with email and password',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', maxLength: 128 }
                }
              }
            }
          }
        },
        responses: {
          '200': { description: 'Authenticated; returns JWT' },
          '400': { description: 'Validation error' },
          '401': { description: 'Invalid credentials' }
        }
      }
    },
    '/orders': {
      get: {
        summary: 'List customer order history (CUSTOMER)',
        description: 'Returns only the authenticated customer orders. Active includes PLACED, ACCEPTED, READY and PICKED_UP. Previous includes DELIVERED and CANCELLED.',
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'query', name: 'status', schema: { type: 'string', enum: ['active', 'previous', 'all'], default: 'all' } },
          { in: 'query', name: 'page', schema: { type: 'integer', minimum: 1, default: 1 } },
          { in: 'query', name: 'limit', schema: { type: 'integer', minimum: 1, maximum: 50, default: 10 } }
        ],
        responses: {
          '200': {
            description: 'Customer orders and pagination metadata',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    orders: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          id: { type: 'string' },
                          status: { $ref: '#/components/schemas/OrderStatus' },
                          total: { type: 'number' },
                          payment_status: { type: 'string' },
                          item_count: { type: 'integer' },
                          restaurant: {
                            type: 'object',
                            properties: {
                              id: { type: 'string' },
                              name: { type: 'string' }
                            }
                          },
                          created_at: { type: 'string', format: 'date-time' },
                          updated_at: { type: 'string', format: 'date-time' }
                        }
                      }
                    },
                    pagination: {
                      type: 'object',
                      properties: {
                        page: { type: 'integer' },
                        limit: { type: 'integer' },
                        total: { type: 'integer' },
                        totalPages: { type: 'integer' },
                        hasNextPage: { type: 'boolean' },
                        hasPreviousPage: { type: 'boolean' }
                      }
                    }
                  }
                }
              }
            }
          },
          '400': { description: 'Invalid query parameters' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Customer role required' }
        }
      },
      post: {
        summary: 'Create an idempotent order (CUSTOMER)',
        security: [{ bearerAuth: [] }],
        parameters: [{
          in: 'header',
          name: 'Idempotency-Key',
          required: true,
          schema: { type: 'string', maxLength: 200 }
        }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['restaurant_id', 'total', 'pickup', 'dropoff', 'item_count'],
                properties: {
                  restaurant_id: { type: 'string', format: 'uuid' },
                  total: { type: 'number', exclusiveMinimum: 0 },
                  pickup: { $ref: '#/components/schemas/Coordinates' },
                  dropoff: { $ref: '#/components/schemas/Coordinates' },
                  item_count: { type: 'integer', minimum: 1 }
                }
              }
            }
          }
        },
        responses: {
          '201': { description: 'Order created' },
          '200': { description: 'Existing order returned for repeated idempotency key' },
          '400': { description: 'Validation error' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Customer role required' }
        }
      }
    },
    '/orders/restaurant': {
      get: {
        summary: 'List restaurant orders (RESTAURANT)',
        description: 'Returns only orders belonging to the authenticated restaurant. Active includes PLACED, ACCEPTED, READY and PICKED_UP. Previous includes DELIVERED and CANCELLED. Results are newest first.',
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'query', name: 'status', schema: { type: 'string', enum: ['active', 'previous', 'all'], default: 'all' } },
          { in: 'query', name: 'page', schema: { type: 'integer', minimum: 1, default: 1 } },
          { in: 'query', name: 'limit', schema: { type: 'integer', minimum: 1, maximum: 50, default: 10 } }
        ],
        responses: {
          '200': {
            description: 'Restaurant orders and pagination metadata',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    orders: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          id: { type: 'string' },
                          status: { $ref: '#/components/schemas/OrderStatus' },
                          total: { type: 'number' },
                          payment_status: { type: 'string' },
                          item_count: { type: 'integer' },
                          customer: {
                            type: 'object',
                            properties: {
                              id: { type: 'string' },
                              name: { type: 'string', nullable: true }
                            }
                          },
                          created_at: { type: 'string', format: 'date-time' },
                          updated_at: { type: 'string', format: 'date-time' }
                        }
                      }
                    },
                    pagination: {
                      type: 'object',
                      properties: {
                        page: { type: 'integer' },
                        limit: { type: 'integer' },
                        total: { type: 'integer' },
                        totalPages: { type: 'integer' },
                        hasNextPage: { type: 'boolean' },
                        hasPreviousPage: { type: 'boolean' }
                      }
                    }
                  }
                }
              }
            }
          },
          '400': { description: 'Invalid query parameters' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Restaurant role required' }
        }
      }
    },    '/orders/{id}': {
      get: {
        summary: 'Get order details (authorized owner or assigned rider)',
        security: [{ bearerAuth: [] }],
        parameters: [{
          in: 'path', name: 'id', required: true,
          schema: { type: 'string', format: 'uuid' }
        }],
        responses: {
          '200': { description: 'Order details and recent events' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Not authorized to view this order' },
          '404': { description: 'Order not found' }
        }
      }
    },
    '/orders/{id}/status': {
      post: {
        summary: 'Transition order lifecycle state',
        description: 'Allowed transitions: PLACED to ACCEPTED or CANCELLED; ACCEPTED to READY or CANCELLED; READY to PICKED_UP or CANCELLED; PICKED_UP to DELIVERED.',
        security: [{ bearerAuth: [] }],
        parameters: [{
          in: 'path', name: 'id', required: true,
          schema: { type: 'string', format: 'uuid' }
        }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: { $ref: '#/components/schemas/OrderStatus' }
                }
              }
            }
          }
        },
        responses: {
          '200': { description: 'Order status updated' },
          '400': { description: 'Invalid transition or validation error' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Role or ownership restriction' },
          '404': { description: 'Order not found' },
          '409': { description: 'Transition conflict or payment requirement' }
        }
      }
    },
    '/orders/{id}/track': {
      get: {
        summary: 'Subscribe to live order tracking (SSE)',
        security: [{ bearerAuth: [] }],
        parameters: [{
          in: 'path', name: 'id', required: true,
          schema: { type: 'string', format: 'uuid' }
        }],
        responses: {
          '200': {
            description: 'Server-Sent Events stream',
            content: { 'text/event-stream': { schema: { type: 'string' } } }
          },
          '401': { description: 'Authentication required' },
          '403': { description: 'Not authorized' },
          '404': { description: 'Order not found' }
        }
      }
    },
    '/riders/{id}/location': {
      post: {
        summary: 'Update own rider location (RIDER)',
        security: [{ bearerAuth: [] }],
        parameters: [{
          in: 'path', name: 'id', required: true,
          schema: { type: 'string', format: 'uuid' }
        }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Coordinates' }
            }
          }
        },
        responses: {
          '200': { description: 'Location accepted' },
          '400': { description: 'Invalid coordinates' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Rider may update only own location' }
        }
      }
    },
    '/riders/{id}/offers': {
      get: {
        summary: 'List own pending rider offers (RIDER)',
        security: [{ bearerAuth: [] }],
        parameters: [{
          in: 'path', name: 'id', required: true,
          schema: { type: 'string', format: 'uuid' }
        }],
        responses: {
          '200': { description: 'Pending unexpired offers' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Rider may view only own offers' }
        }
      }
    },
    '/riders/{id}/batches/{batchId}/accept': {
      post: {
        summary: 'Accept both orders in own dispatch batch atomically (RIDER)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } },
          { in: 'path', name: 'batchId', required: true, schema: { type: 'string', format: 'uuid' } }
        ],
        responses: {
          '200': { description: 'Both batch orders assigned successfully' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Batch belongs to another rider' },
          '404': { description: 'Batch not found' },
          '409': { description: 'Batch expired or one or more orders unavailable' }
        }
      }
    },    '/riders/{id}/offers/{offerId}/accept': {
      post: {
        summary: 'Accept own dispatch offer (RIDER)',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path', name: 'id', required: true,
            schema: { type: 'string', format: 'uuid' }
          },
          {
            in: 'path', name: 'offerId', required: true,
            schema: { type: 'string', format: 'uuid' }
          }
        ],
        responses: {
          '200': { description: 'Offer accepted' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Offer belongs to another rider' },
          '404': { description: 'Offer not found' },
          '409': { description: 'Offer expired or no longer available' }
        }
      }
    },
    '/payments/webhook': {
      post: {
        summary: 'Process signed payment webhook',
        description: 'Requires X-Signature in the format t=<unix timestamp>,v1=<hex HMAC-SHA256>. The signature covers timestamp + "." + raw request body.',
        security: [],
        parameters: [{
          in: 'header', name: 'X-Signature', required: true,
          schema: { type: 'string' }
        }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['id', 'type', 'data'],
                properties: {
                  id: { type: 'string' },
                  type: { type: 'string', enum: ['payment.succeeded'] },
                  data: {
                    type: 'object',
                    required: ['order_id', 'amount'],
                    properties: {
                      order_id: { type: 'string', format: 'uuid' },
                      amount: { type: 'number', exclusiveMinimum: 0 }
                    }
                  }
                }
              }
            }
          }
        },
        responses: {
          '200': { description: 'Webhook processed successfully' },
          '400': { description: 'Invalid webhook body' },
          '401': { description: 'Invalid, malformed or stale signature' },
          '404': { description: 'Order not found' },
          '409': { description: 'Duplicate event, amount mismatch or closed order' }
        }
      }
    },
    '/support/ask': {
      post: {
        summary: 'Ask an order-grounded support question',
        description: 'Uses Groq for intent classification when configured; answers are constructed exclusively from order status, recorded events and latest rider location. Falls back to deterministic classification when Groq is unavailable. The model never supplies order facts.',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['question'],
                properties: {
                  question: { type: 'string', minLength: 3 },
                  order_id: { type: 'string', format: 'uuid' }
                }
              }
            }
          }
        },
        responses: {
          '200': { description: 'Evidence-grounded support answer, evidence and support mode (groq or fallback)' },
          '400': { description: 'Validation error' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Not authorized for requested order' },
          '404': { description: 'Order not found' }
        }
      }
    },
    '/restaurants/{restaurantId}/menu': {
      get: {
        summary: 'Browse available menu items for a restaurant (CUSTOMER)',
        description: 'Returns only available menu items belonging to the specified restaurant.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path',
            name: 'restaurantId',
            required: true,
            schema: { type: 'string', format: 'uuid' }
          }
        ],
        responses: {
          '200': { description: 'Restaurant details and available menu items' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Customer role required' },
          '404': { description: 'Restaurant not found' }
        }
      }
    },
    '/reviews': {
      post: {
        summary: 'Submit a restaurant review for a delivered order (CUSTOMER)',
        description: 'Allows a customer to submit one one-to-five-star review per delivered order, with an optional comment.',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['order_id', 'rating'],
                properties: {
                  order_id: { type: 'string', format: 'uuid' },
                  rating: { type: 'integer', minimum: 1, maximum: 5 },
                  comment: { type: 'string', maxLength: 1000 }
                }
              }
            }
          }
        },
        responses: {
          '201': { description: 'Review submitted successfully' },
          '400': { description: 'Order is not delivered or validation failed' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Customer role required' },
          '404': { description: 'Order not found' },
          '409': { description: 'Order already reviewed' }
        }
      }
    },
    '/restaurants/{restaurantId}/reviews': {
      get: {
        summary: 'List restaurant reviews with pagination (CUSTOMER)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'restaurantId', required: true, schema: { type: 'string', format: 'uuid' } },
          { in: 'query', name: 'page', schema: { type: 'integer', minimum: 1, default: 1 } },
          { in: 'query', name: 'limit', schema: { type: 'integer', minimum: 1, maximum: 50, default: 10 } }
        ],
        responses: {
          '200': { description: 'Restaurant reviews and pagination metadata' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Customer role required' },
          '404': { description: 'Restaurant not found' }
        }
      }
    },
    '/restaurants/{restaurantId}/rating': {
      get: {
        summary: 'Get restaurant average rating and review count (CUSTOMER)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'restaurantId', required: true, schema: { type: 'string', format: 'uuid' } }
        ],
        responses: {
          '200': { description: 'Restaurant average rating and total review count' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Customer role required' },
          '404': { description: 'Restaurant not found' }
        }
      }
    },    '/menu': {
      get: {
        summary: 'List own restaurant menu (RESTAURANT)',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Restaurant menu items' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Restaurant role required' }
        }
      },
      post: {
        summary: 'Create a restaurant menu item (RESTAURANT)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'price'],
                properties: {
                  name: { type: 'string', maxLength: 120 },
                  description: { type: 'string', maxLength: 500 },
                  price: { type: 'number', minimum: 0.01 }
                }
              }
            }
          }
        },
        responses: {
          '201': { description: 'Menu item created' },
          '400': { description: 'Validation error' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Restaurant role required' }
        }
      }
    },
    '/menu/{id}': {
      patch: {
        summary: 'Update own restaurant menu item (RESTAURANT)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string' } }
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string', maxLength: 120 },
                  description: { type: 'string', maxLength: 500 },
                  price: { type: 'number', minimum: 0.01 },
                  isAvailable: { type: 'boolean' }
                }
              }
            }
          }
        },
        responses: {
          '200': { description: 'Menu item updated' },
          '400': { description: 'Validation error' },
          '401': { description: 'Authentication required' },
          '403': { description: 'Restaurant role required' },
          '404': { description: 'Menu item not found' }
        }
      }
    },    '/eval/actors': {
      post: {
        summary: 'Create evaluation actors (evaluation mode only)',
        description: 'Available only when EVAL_ENABLED=true. Must remain disabled in production.',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['riders', 'restaurants', 'customers', 'near'],
                properties: {
                  riders: { type: 'integer', minimum: 0, maximum: 500 },
                  restaurants: { type: 'integer', minimum: 0, maximum: 100 },
                  customers: { type: 'integer', minimum: 0, maximum: 1000 },
                  near: {
                    type: 'object',
                    required: ['lat', 'lng'],
                    properties: {
                      lat: { type: 'number', minimum: -90, maximum: 90 },
                      lng: { type: 'number', minimum: -180, maximum: 180 }
                    }
                  },
                  rider_capacity: {
                    type: 'integer',
                    minimum: 1,
                    maximum: 20,
                    default: 2
                  }
                }
              }
            }
          }
        },
        responses: {
          '201': { description: 'Evaluation actors created' },
          '400': { description: 'Validation error' },
          '404': { description: 'Evaluation mode disabled' }
        }
      }
    }
  }
};
app.get('/', (_req, res) => {
  res.type('html').send(`
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <meta name="theme-color" content="#0b0b10">
        <title>Tomato Live | Food Delivery Infrastructure</title>
        <style>
          * { box-sizing: border-box; }

          body {
            margin: 0;
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 28px;
            font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            color: #f8fafc;
            background:
              radial-gradient(ellipse at 12% 15%, rgba(239, 68, 68, .19), transparent 38%),
              radial-gradient(ellipse at 88% 82%, rgba(153, 27, 27, .16), transparent 38%),
              radial-gradient(ellipse at 50% 50%, #19131a, #0b0b10 72%);
            overflow-x: hidden;
          }

          body::before {
            content: "";
            position: fixed;
            inset: 0;
            pointer-events: none;
            opacity: .16;
            background-image: linear-gradient(rgba(255,255,255,.035) 1px, transparent 1px),
                              linear-gradient(90deg, rgba(255,255,255,.035) 1px, transparent 1px);
            background-size: 48px 48px;
            mask-image: linear-gradient(to bottom, black, transparent 85%);
          }

          .container {
            position: relative;
            width: 100%;
            max-width: 820px;
            padding: 76px 58px 48px;
            text-align: center;
            border: 1px solid rgba(255,255,255,.13);
            border-radius: 30px;
            background: linear-gradient(145deg, rgba(255,255,255,.105), rgba(255,255,255,.035));
            box-shadow: 0 35px 100px rgba(0,0,0,.48), inset 0 1px 0 rgba(255,255,255,.10);
            backdrop-filter: blur(24px);
            -webkit-backdrop-filter: blur(24px);
            animation: appear .8s ease both;
          }

          .container::before {
            content: "";
            position: absolute;
            top: 0;
            left: 15%;
            width: 70%;
            height: 1px;
            background: linear-gradient(90deg, transparent, rgba(255,120,110,.8), transparent);
          }

          .brand {
            display: inline-flex;
            align-items: center;
            gap: 10px;
            margin-bottom: 28px;
            padding: 9px 15px;
            border: 1px solid rgba(248,113,113,.22);
            border-radius: 999px;
            background: rgba(239,68,68,.08);
            color: #fca5a5;
            font-size: 11px;
            font-weight: 700;
            letter-spacing: 2.5px;
            text-transform: uppercase;
          }

          .brand-dot {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            background: #fb6256;
            box-shadow: 0 0 12px rgba(251,98,86,.9);
          }

          h1 {
            margin: 0;
            font-size: clamp(46px, 8vw, 76px);
            font-weight: 750;
            letter-spacing: -4px;
            line-height: 1.08;
          }

          h1 span {
            background: linear-gradient(110deg, #ff9385, #ef4444 55%, #c02626);
            -webkit-background-clip: text;
            background-clip: text;
            color: transparent;
          }

          .subtitle {
            margin-top: 17px;
            color: #e4e4e7;
            font-size: 15px;
            font-weight: 500;
            letter-spacing: 2px;
            text-transform: uppercase;
          }

          .description {
            max-width: 560px;
            margin: 23px auto 42px;
            color: #a1a1aa;
            font-size: 16px;
            line-height: 1.85;
          }

          .links {
            display: flex;
            justify-content: center;
            flex-wrap: wrap;
            gap: 15px;
          }

          .button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 220px;
            padding: 16px 25px;
            border: 1px solid rgba(255,120,110,.55);
            border-radius: 13px;
            color: white;
            background: linear-gradient(135deg, #ef5145, #c92d30);
            box-shadow: 0 10px 30px rgba(220,38,38,.20), inset 0 1px 0 rgba(255,255,255,.22);
            font-size: 14px;
            font-weight: 700;
            text-decoration: none;
            transition: transform .25s ease, box-shadow .25s ease, background .25s ease;
          }

          .button.secondary {
            border-color: rgba(255,255,255,.16);
            background: rgba(255,255,255,.055);
            box-shadow: inset 0 1px 0 rgba(255,255,255,.08);
            color: #f4f4f5;
          }

          .button:hover {
            transform: translateY(-4px);
            box-shadow: 0 16px 36px rgba(220,38,38,.30);
          }

          .button.secondary:hover {
            border-color: rgba(248,113,113,.45);
            background: rgba(255,255,255,.10);
            box-shadow: 0 14px 32px rgba(0,0,0,.25);
          }

          .footer {
            margin-top: 55px;
            padding-top: 23px;
            border-top: 1px solid rgba(255,255,255,.08);
            color: #71717a;
            font-size: 10px;
            font-weight: 600;
            letter-spacing: 2px;
          }

          @keyframes appear {
            from { opacity: 0; transform: translateY(18px); }
            to { opacity: 1; transform: translateY(0); }
          }

          @media (max-width: 560px) {
            body { padding: 18px; }
            .container { padding: 52px 23px 30px; border-radius: 23px; }
            h1 { letter-spacing: -2.5px; }
            .description { font-size: 14px; }
            .links { flex-direction: column; }
            .button { width: 100%; }
            .footer { font-size: 9px; letter-spacing: 1px; }
          }

          @media (prefers-reduced-motion: reduce) {
            *, *::before, *::after {
              animation-duration: .01ms !important;
              transition-duration: .01ms !important;
            }
          }

          body::after {
            content: "";
            position: fixed;
            z-index: 0;
            width: 42vw;
            height: 42vw;
            min-width: 320px;
            min-height: 320px;
            left: -12vw;
            top: -18vw;
            border-radius: 50%;
            background: radial-gradient(circle, rgba(239,68,68,.19), transparent 68%);
            filter: blur(22px);
            pointer-events: none;
            animation: ambientDrift 16s ease-in-out infinite alternate;
          }

          .container {
            z-index: 1;
            isolation: isolate;
            animation: appear .8s ease both, cardFloat 9s ease-in-out 1s infinite;
          }

          .container::after {
            content: "";
            position: absolute;
            z-index: -1;
            inset: -1px;
            border-radius: inherit;
            background: linear-gradient(125deg, rgba(255,255,255,.12), transparent 35%, rgba(239,68,68,.10) 75%, transparent);
            opacity: .55;
            pointer-events: none;
            animation: glassShimmer 8s ease-in-out infinite alternate;
          }

          .brand-dot {
            animation: statusPulse 2.4s ease-in-out infinite;
          }

          .button {
            position: relative;
            overflow: hidden;
          }

          .button::after {
            content: "";
            position: absolute;
            top: -80%;
            left: -55%;
            width: 35%;
            height: 260%;
            transform: rotate(25deg);
            background: linear-gradient(90deg, transparent, rgba(255,255,255,.22), transparent);
            transition: left .65s ease;
            pointer-events: none;
          }

          .button:hover::after {
            left: 130%;
          }

          @keyframes ambientDrift {
            from { transform: translate3d(0,0,0) scale(1); }
            to { transform: translate3d(28vw,22vh,0) scale(1.3); }
          }

          @keyframes cardFloat {
            0%, 100% { transform: translateY(0); }
            50% { transform: translateY(-7px); }
          }

          @keyframes glassShimmer {
            from { opacity: .25; }
            to { opacity: .75; }
          }

          @keyframes statusPulse {
            0%, 100% { box-shadow: 0 0 8px rgba(251,98,86,.55); }
            50% { box-shadow: 0 0 19px rgba(251,98,86,1); }
          }
          /* TOMATO_PREMIUM_FINISH */
          .container {
            border-color: rgba(255,255,255,.18);
            box-shadow:
              0 40px 110px rgba(0,0,0,.52),
              0 0 65px rgba(220,38,38,.075),
              inset 0 1px 0 rgba(255,255,255,.16);
            transition: border-color .4s ease, box-shadow .4s ease;
          }

          .container:hover {
            border-color: rgba(255,255,255,.24);
            box-shadow:
              0 45px 120px rgba(0,0,0,.55),
              0 0 80px rgba(220,38,38,.11),
              inset 0 1px 0 rgba(255,255,255,.18);
          }

          h1 span {
            background-size: 200% 200%;
            animation: titleGradient 7s ease-in-out infinite alternate;
          }

          .brand {
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            box-shadow: inset 0 1px 0 rgba(255,255,255,.07);
          }

          .button:active {
            transform: translateY(-1px) scale(.98);
          }

          .button:focus-visible {
            outline: 2px solid #fca5a5;
            outline-offset: 5px;
          }

          @keyframes titleGradient {
            from { background-position: 0% 50%; }
            to { background-position: 100% 50%; }
          }

          @media (max-width: 560px) {
            .container:hover { transform: none; }
          }
/* TOMATO_ACCESSIBILITY_RESPONSIVE_POLISH */
html { color-scheme: dark; }

::selection {
  color: #fff;
  background: rgba(239,68,68,.55);
}

.button {
  min-height: 54px;
}

@media (max-width: 560px) {
  body { padding: 14px; }
  .container {
    width: 100%;
    padding: 42px 20px 28px;
    border-radius: 22px;
  }
  h1 { font-size: clamp(40px, 12vw, 58px); }
  .subtitle { font-size: 12px; letter-spacing: 1.5px; }
  .description { line-height: 1.7; }
  .button { min-height: 52px; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
  }
}</style>
      </head>
      <body>
        <main class="container">
          <div class="brand"><span class="brand-dot"></span> Food Delivery Infrastructure</div>
          <h1>Tomato <span>Live</span></h1>
          <div class="subtitle">Backend Platform</div>
          <p class="description">
            Reliable order processing, intelligent rider dispatch,
            secure payment verification, and real-time delivery tracking.
          </p>
          <nav class="links" aria-label="API resources">
            <a class="button" href="/docs">Explore API Endpoints</a>
            <a class="button secondary" href="/health">Check API Health</a>
          </nav>
          <footer class="footer">POWERED BY TYPESCRIPT &middot; EXPRESS &middot; REDIS &middot; POSTGRESQL</footer>
        </main>
      </body>
    </html>
  `);
});

app.get('/health', (_req, res) => {
  res.status(200).type('html').send(`
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <meta name="theme-color" content="#0b0b10">
        <title>Tomato Live | System Status</title>
        <style>
          * { box-sizing: border-box; }

          body {
            margin: 0;
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 26px;
            font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            color: #f8fafc;
            background:
              radial-gradient(ellipse at 14% 16%, rgba(239,68,68,.17), transparent 38%),
              radial-gradient(ellipse at 85% 82%, rgba(22,163,74,.10), transparent 36%),
              radial-gradient(ellipse at 50% 50%, #17131a, #0b0b10 72%);
          }

          .card {
            position: relative;
            width: 100%;
            max-width: 700px;
            padding: 58px 50px 38px;
            text-align: center;
            border: 1px solid rgba(255,255,255,.13);
            border-radius: 28px;
            background: linear-gradient(145deg, rgba(255,255,255,.10), rgba(255,255,255,.035));
            box-shadow: 0 32px 90px rgba(0,0,0,.46), inset 0 1px 0 rgba(255,255,255,.10);
            backdrop-filter: blur(24px);
            -webkit-backdrop-filter: blur(24px);
          }

          .card::before {
            content: "";
            position: absolute;
            top: 0;
            left: 15%;
            width: 70%;
            height: 1px;
            background: linear-gradient(90deg, transparent, rgba(248,113,113,.8), transparent);
          }

          .eyebrow {
            display: inline-block;
            padding: 9px 14px;
            border: 1px solid rgba(248,113,113,.20);
            border-radius: 999px;
            background: rgba(239,68,68,.07);
            color: #fca5a5;
            font-size: 10px;
            font-weight: 700;
            letter-spacing: 2.5px;
            text-transform: uppercase;
          }

          h1 {
            margin: 25px 0 12px;
            font-size: clamp(43px, 8vw, 66px);
            font-weight: 750;
            letter-spacing: -3px;
          }

          h1 span {
            background: linear-gradient(110deg, #ff9385, #ef4444 60%, #c02626);
            -webkit-background-clip: text;
            background-clip: text;
            color: transparent;
          }

          .description {
            max-width: 470px;
            margin: 0 auto 32px;
            color: #a1a1aa;
            font-size: 15px;
            line-height: 1.8;
          }


          .service-details {
            display: grid;
            gap: 10px;
            color: rgba(255,255,255,.65);
            font-size: 13px;
            text-align: right;
          }

          .service-details strong {
            display: inline-block;
            min-width: 42px;
            margin-left: 5px;
            color: #86efac;
            text-transform: capitalize;
          }

          .service-details strong[data-state="down"],
          .service-details strong[data-state="degraded"],
          .service-details strong[data-state="unknown"] {
            color: #fca5a5;
          }

          .health-actions {
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 14px;
            margin-top: 18px;
          }

          .health-actions button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 175px;
            min-height: 46px;
            padding: 12px 20px;
            border: 1px solid rgba(255,120,110,.55);
            border-radius: 13px;
            color: white;
            background: linear-gradient(135deg, #ef5145, #c92d30);
            box-shadow: 0 10px 30px rgba(220,38,38,.20), inset 0 1px 0 rgba(255,255,255,.22);
            font: inherit;
            font-size: 13px;
            font-weight: 700;
            cursor: pointer;
            transition: transform .25s ease, box-shadow .25s ease;
          }

          .health-actions button {
            position: relative;
            overflow: hidden;
            isolation: isolate;
          }

          .health-actions button::after {
            content: "";
            position: absolute;
            z-index: 1;
            top: -80%;
            left: -55%;
            width: 35%;
            height: 260%;
            transform: rotate(25deg);
            background: linear-gradient(90deg, transparent, rgba(255,255,255,.32), transparent);
            animation: healthButtonShine 3.5s ease-in-out infinite;
            pointer-events: none;
          }

          .health-actions button:hover::after {
            animation-duration: 1.2s;
          }

          @keyframes healthButtonShine {
            0%, 15% { left: -55%; }
            75%, 100% { left: 130%; }
          }

          .health-actions button:hover:not(:disabled) {
            transform: translateY(-4px);
            box-shadow: 0 16px 36px rgba(220,38,38,.30);
          }

          .health-actions button:disabled {
            cursor: wait;
            opacity: .6;
          }

          .health-actions button:focus-visible {
            outline: 2px solid #fb7185;
            outline-offset: 4px;
          }

          #last-checked {
            color: rgba(255,255,255,.48);
            font-size: 12px;
          }

          #system-status[data-state="degraded"],
          #system-status[data-state="down"] {
            border-color: rgba(248,113,113,.35);
            background: rgba(127,29,29,.16);
            color: #fecaca;
          }

          #system-status[data-state="degraded"] .dot,
          #system-status[data-state="down"] .dot {
            background: #f87171;
            box-shadow: 0 0 14px rgba(248,113,113,.75);
          }

          .service-details strong[data-state="disconnected"] {
            color: #fca5a5;
          }
          .health-value[data-state="degraded"],
          .health-value[data-state="unavailable"] {
            color: #fca5a5;
          }

          @media (max-width: 520px) {
            .service-details { text-align: left; }
            .health-actions { align-items: flex-start; }
          }
          .status {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 11px;
            padding: 13px 21px;
            border: 1px solid rgba(74,222,128,.24);
            border-radius: 999px;
            background: rgba(34,197,94,.09);
            color: #86efac;
            font-size: 13px;
            font-weight: 700;
            letter-spacing: .4px;
          }

          .dot {
            width: 9px;
            height: 9px;
            border-radius: 50%;
            background: #4ade80;
            box-shadow: 0 0 14px rgba(74,222,128,.85);
          }

          .health {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            margin-top: 32px;
            padding: 23px 25px;
            text-align: left;
            border: 1px solid rgba(255,255,255,.10);
            border-radius: 17px;
            background: rgba(0,0,0,.17);
            box-shadow: inset 0 1px 0 rgba(255,255,255,.04);
          }

          .health-label {
            color: #a1a1aa;
            font-size: 13px;
          }

          .health-value {
            display: flex;
            align-items: center;
            gap: 9px;
            color: #86efac;
            font-size: 17px;
            font-weight: 700;
          }

          .health-value::before {
            content: "";
            width: 7px;
            height: 7px;
            border-radius: 50%;
            background: #4ade80;
            box-shadow: 0 0 10px rgba(74,222,128,.7);
          }

          footer {
            margin-top: 38px;
            padding-top: 22px;
            border-top: 1px solid rgba(255,255,255,.08);
            color: #71717a;
            font-size: 10px;
            font-weight: 600;
            letter-spacing: 1.7px;
          }

          @media (max-width: 520px) {
            .card { padding: 43px 23px 29px; }
            h1 { letter-spacing: -2px; }
            .health { padding: 19px; }
            .health-value { font-size: 15px; }
            footer { font-size: 9px; letter-spacing: 1px; }
          }

          body::before {
            content: "";
            position: fixed;
            z-index: 0;
            width: 44vw;
            height: 44vw;
            min-width: 320px;
            min-height: 320px;
            right: -14vw;
            bottom: -20vw;
            border-radius: 50%;
            background: radial-gradient(circle, rgba(22,163,74,.13), transparent 68%);
            filter: blur(24px);
            pointer-events: none;
            animation: healthAmbient 18s ease-in-out infinite alternate;
          }

          .card {
            z-index: 1;
            isolation: isolate;
            animation: healthAppear .85s ease both, healthFloat 10s ease-in-out 1s infinite;
          }

          .card::after {
            content: "";
            position: absolute;
            z-index: -1;
            inset: -1px;
            border-radius: inherit;
            background: linear-gradient(135deg, rgba(255,255,255,.13), transparent 40%, rgba(22,163,74,.09));
            opacity: .5;
            pointer-events: none;
            animation: healthShimmer 9s ease-in-out infinite alternate;
          }

          .dot,
          .health-value::before {
            animation: healthPulse 2.2s ease-in-out infinite;
          }

          .status {
            box-shadow: 0 0 28px rgba(34,197,94,.07), inset 0 1px 0 rgba(255,255,255,.07);
          }

          .health {
            transition: border-color .3s ease, background .3s ease, transform .3s ease;
          }

          .health:hover {
            transform: translateY(-3px);
            border-color: rgba(74,222,128,.23);
            background: rgba(0,0,0,.24);
          }

          @keyframes healthAmbient {
            from { transform: translate3d(0,0,0) scale(1); }
            to { transform: translate3d(-24vw,-18vh,0) scale(1.25); }
          }

          @keyframes healthAppear {
            from { opacity: 0; transform: translateY(20px); }
            to { opacity: 1; transform: translateY(0); }
          }

          @keyframes healthFloat {
            0%, 100% { translate: 0 0; }
            50% { translate: 0 -6px; }
          }

          @keyframes healthShimmer {
            from { opacity: .2; }
            to { opacity: .65; }
          }

          @keyframes healthPulse {
            0%, 100% { box-shadow: 0 0 8px rgba(74,222,128,.45); }
            50% { box-shadow: 0 0 19px rgba(74,222,128,.95); }
          }

          @media (prefers-reduced-motion: reduce) {
            *, *::before, *::after {
              animation: none !important;
              transition: none !important;
              translate: none !important;
            }
          }
          /* TOMATO_PREMIUM_FINISH */
          .card {
            border-color: rgba(255,255,255,.18);
            box-shadow:
              0 40px 110px rgba(0,0,0,.52),
              0 0 65px rgba(220,38,38,.065),
              inset 0 1px 0 rgba(255,255,255,.16);
            transition: border-color .4s ease, box-shadow .4s ease;
          }

          .card:hover {
            border-color: rgba(255,255,255,.24);
            box-shadow:
              0 45px 120px rgba(0,0,0,.55),
              0 0 80px rgba(220,38,38,.09),
              inset 0 1px 0 rgba(255,255,255,.18);
          }

          h1 span {
            background-size: 200% 200%;
            animation: titleGradient 7s ease-in-out infinite alternate;
          }

          .eyebrow {
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            box-shadow: inset 0 1px 0 rgba(255,255,255,.07);
          }

          .status {
            box-shadow:
              0 0 30px rgba(34,197,94,.10),
              inset 0 1px 0 rgba(255,255,255,.09);
            animation: statusGlow 4s ease-in-out infinite alternate;
          }

          .health-value {
            text-shadow: 0 0 18px rgba(74,222,128,.16);
          }

          @keyframes titleGradient {
            from { background-position: 0% 50%; }
            to { background-position: 100% 50%; }
          }

          @keyframes statusGlow {
            from { box-shadow: 0 0 18px rgba(34,197,94,.06), inset 0 1px 0 rgba(255,255,255,.06); }
            to { box-shadow: 0 0 34px rgba(34,197,94,.15), inset 0 1px 0 rgba(255,255,255,.10); }
          }
/* TOMATO_ACCESSIBILITY_RESPONSIVE_POLISH */
html { color-scheme: dark; }

::selection {
  color: #fff;
  background: rgba(239,68,68,.55);
}

.health {
  min-height: 76px;
}

@media (max-width: 520px) {
  body { padding: 14px; }
  .card {
    width: 100%;
    padding: 38px 20px 27px;
    border-radius: 22px;
  }
  h1 { font-size: clamp(39px, 11vw, 54px); }
  .description { font-size: 14px; line-height: 1.7; }
  .health {
    gap: 10px;
    padding: 17px;
  }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
    translate: none !important;
  }
}</style>
      </head>
      <body>
        <main class="card">
          <div class="eyebrow">Food Delivery Infrastructure</div>
          <h1>Tomato <span>Live</span></h1>
          <p class="description">
            Real-time delivery infrastructure. Monitoring API availability and system status.
          </p>
          <div class="status" id="system-status" aria-live="polite">
            <span class="dot" id="system-dot"></span>
            <span id="system-message">Checking system status...</span>
          </div>
          <section class="health" aria-label="API health status">
            <div>
              <div class="health-label">API Health Status</div>
              <div class="health-value" id="api-health">Checking...</div>
            </div>
            <div class="service-details">
              <div>Database <strong id="database-health">Checking...</strong></div>
              <div>Redis <strong id="redis-health">Checking...</strong></div>
            </div>
          </section>
          <div class="health-actions">
            <button id="refresh-status" type="button">Check Again</button>
            <span id="last-checked">Waiting for first check...</span>
          </div>
          <script nonce="${res.locals.cspNonce}">
            (() => {
              const elements = {
                system: document.getElementById('system-status'),
                message: document.getElementById('system-message'),
                api: document.getElementById('api-health'),
                database: document.getElementById('database-health'),
                redis: document.getElementById('redis-health'),
                last: document.getElementById('last-checked'),
                button: document.getElementById('refresh-status')
              };

              const setStatus = (element, value) => {
                element.textContent = value;
                element.dataset.state = value.toLowerCase();
              };

              let isChecking = false;

              async function checkHealth() {
                if (isChecking) return;
                isChecking = true;

                setStatus(elements.api, 'Checking...');
                setStatus(elements.database, 'Checking...');
                setStatus(elements.redis, 'Checking...');

                try {
                  const response = await fetch('/health/status', { cache: 'no-store' });
                  const data = await response.json();
                  const healthy = response.ok && data.status === 'healthy';

                  elements.system.dataset.state = healthy ? 'healthy' : 'degraded';
                  elements.message.textContent = healthy ? 'System Operational' : 'System Degraded';
                  setStatus(elements.api, healthy ? 'Healthy' : 'Degraded');
                  setStatus(elements.database, data.services?.database === 'up' ? 'Connected' : 'Disconnected');
                  setStatus(elements.redis, data.services?.redis === 'up' ? 'Connected' : 'Disconnected');
                  elements.last.textContent = 'Last checked: ' + new Date(data.timestamp || Date.now()).toLocaleTimeString();
                } catch {
                  elements.system.dataset.state = 'down';
                  elements.message.textContent = 'System Unavailable';
                  setStatus(elements.api, 'Unavailable');
                  setStatus(elements.database, 'Unknown');
                  setStatus(elements.redis, 'Unknown');
                  elements.last.textContent = 'Last check failed: ' + new Date().toLocaleTimeString();
                } finally {
                  isChecking = false;
                }
              }

              elements.button.addEventListener('click', checkHealth);
              checkHealth();
              window.setInterval(checkHealth, 15000);
            })();
          </script>
          <footer>POWERED BY TYPESCRIPT &middot; EXPRESS &middot; REDIS &middot; POSTGRESQL</footer>
        </main>
      </body>
    </html>
  `);
});

app.get('/health/status', async (_req, res) => {
  const results = await Promise.allSettled([
    prisma.$queryRaw`SELECT 1`,
    redis.ping()
  ]);

  const database = results[0].status === 'fulfilled' ? 'up' : 'down';
  const redisStatus = results[1].status === 'fulfilled' ? 'up' : 'down';
  const healthy = database === 'up' && redisStatus === 'up';

  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'healthy' : 'degraded',
    timestamp: new Date().toISOString(),
    services: {
      api: 'up',
      database,
      redis: redisStatus
    }
  });
});
app.get('/docs.json', (_req, res) => res.json(openapi));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));

app.use('/api/auth', authLimiter, auth);

app.use('/api/payments/webhook', webhookLimiter);
app.use('/api/payments', payments);

app.use('/api/orders', tracking);

app.use('/api', generalLimiter);
app.use('/api/orders', orders);
app.use('/api', reviews);

app.use('/api/menu', menu);
app.use('/api/restaurants', restaurantMenu);

app.use('/api/riders', riders);
app.use('/api/support', support);
app.use('/api/eval', evalRoutes);

app.use((_req, res) =>
  res.status(404).json(errorBody('NOT_FOUND', 'Route not found'))
);

app.use((
  err: unknown,
  _req: express.Request,
  res: express.Response,
  _next: express.NextFunction
) => {
  if (err instanceof HttpError) {
    return res.status(err.status).json(errorBody(err.code, err.message));
  }

  if (
    err &&
    typeof err === 'object' &&
    'type' in err &&
    (err as any).type === 'entity.parse.failed'
  ) {
    return res.status(400).json(
      errorBody('INVALID_JSON', 'Request body contains invalid JSON')
    );
  }

  if (err && typeof err === 'object' && 'issues' in err) {
    return res.status(400).json(
      errorBody(
        'VALIDATION_ERROR',
        'Request validation failed',
        (err as any).issues
      )
    );
  }

  if (
    err &&
    typeof err === 'object' &&
    'code' in err &&
    (err as any).code === 'P2002'
  ) {
    return res.status(409).json(
      errorBody(
        'CONFLICT',
        'A record with these unique fields already exists'
      )
    );
  }

  console.error(err);

  return res.status(500).json(
    errorBody('INTERNAL_ERROR', 'An unexpected error occurred')
  );
});

export default app;







