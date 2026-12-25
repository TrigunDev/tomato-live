import express from 'express';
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

const app = express();

app.use(helmet());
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
        <meta name="theme-color" content="#160b0b">
        <title>Tomato Live API</title>
        <style>
          * {
            box-sizing: border-box;
          }

          body {
            margin: 0;
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 24px;
            font-family: Arial, Helvetica, sans-serif;
            color: #fff;
            background:
              radial-gradient(ellipse at 15% 15%, rgba(190, 35, 35, 0.32), transparent 45%),
              radial-gradient(ellipse at 85% 85%, rgba(110, 20, 20, 0.35), transparent 45%),
              linear-gradient(135deg, #160b0b, #241010 55%, #100909);
          }

          .container {
            width: 100%;
            max-width: 760px;
            padding: 65px 35px;
            text-align: center;
            border: 1px solid rgba(255, 255, 255, 0.12);
            border-radius: 24px;
            background: rgba(255, 255, 255, 0.055);
            box-shadow: 0 25px 80px rgba(0, 0, 0, 0.35);
            backdrop-filter: blur(12px);
          }

          .brand {
            margin-bottom: 18px;
            color: #ff6b55;
            font-size: 13px;
            font-weight: bold;
            letter-spacing: 4px;
            text-transform: uppercase;
          }

          h1 {
            margin: 0 0 18px;
            font-size: clamp(38px, 7vw, 60px);
            letter-spacing: -2px;
          }

          h1 span {
            color: #ff5948;
          }

          .description {
            max-width: 530px;
            margin: 0 auto 38px;
            color: #c9bcbc;
            font-size: 17px;
            line-height: 1.8;
          }

          .links {
            display: flex;
            justify-content: center;
            flex-wrap: wrap;
            gap: 16px;
          }

          .button {
            display: inline-block;
            min-width: 205px;
            padding: 16px 23px;
            border: 1px solid #ff5948;
            border-radius: 10px;
            color: #fff;
            background: #e94335;
            font-size: 15px;
            font-weight: bold;
            text-decoration: none;
            transition: 0.2s ease;
          }

          .button.secondary {
            color: #ff8275;
            background: transparent;
          }

          .button:hover {
            transform: translateY(-3px);
            background: #ff5948;
            color: #fff;
            box-shadow: 0 10px 25px rgba(233, 67, 53, 0.25);
          }

          .footer {
            margin-top: 42px;
            color: #8f7e7e;
            font-size: 12px;
            letter-spacing: 1px;
          }

          @media (max-width: 520px) {
            .container {
              padding: 45px 22px;
            }

            .links {
              flex-direction: column;
            }

            .button {
              width: 100%;
            }
          }
        </style>
      </head>
      <body>
        <main class="container">
          <div class="brand">Food Delivery Backend</div>
          <h1>Tomato <span>Live</span> API</h1>
          <p class="description">
            Reliable order processing, automatic rider dispatch,
            payment verification and real-time delivery tracking.
          </p>

          <div class="links">
            <a class="button" href="/docs">Explore API Endpoints</a>
            <a class="button secondary" href="/health">Check API Health</a>
          </div>

          <div class="footer">POWERED BY TYPESCRIPT · EXPRESS · REDIS · POSTGRESQL</div>
        </main>
      </body>
    </html>
  `);
});app.get('/health', (_req, res) => {
  res.status(200).type('html').send(`
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <meta name="theme-color" content="#101014">
        <title>Tomato Live | System Status</title>
        <style>
          * { box-sizing: border-box; }

          body {
            margin: 0;
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 24px;
            font-family: Arial, Helvetica, sans-serif;
            color: #f8fafc;
            background:
              radial-gradient(ellipse at 15% 15%, rgba(220, 38, 38, .20), transparent 42%),
              radial-gradient(ellipse at 85% 85%, rgba(153, 27, 27, .16), transparent 42%),
              #101014;
          }

          .card {
            width: 100%;
            max-width: 680px;
            padding: 58px 42px;
            text-align: center;
            border: 1px solid rgba(255,255,255,.10);
            border-radius: 24px;
            background: rgba(255,255,255,.045);
            box-shadow: 0 24px 80px rgba(0,0,0,.35);
          }

          .eyebrow {
            color: #f87171;
            font-size: 12px;
            font-weight: 700;
            letter-spacing: 3px;
            text-transform: uppercase;
          }

          h1 {
            margin: 16px 0 12px;
            font-size: clamp(38px, 8vw, 58px);
            letter-spacing: -2px;
          }

          h1 span { color: #ef4444; }

          .description {
            margin: 0 auto 34px;
            max-width: 440px;
            color: #a1a1aa;
            line-height: 1.7;
          }

          .status {
            display: inline-flex;
            align-items: center;
            gap: 10px;
            padding: 12px 20px;
            border: 1px solid rgba(34,197,94,.28);
            border-radius: 999px;
            background: rgba(34,197,94,.10);
            color: #4ade80;
            font-size: 14px;
            font-weight: 700;
          }

          .dot {
            width: 9px;
            height: 9px;
            border-radius: 50%;
            background: #22c55e;
            box-shadow: 0 0 12px rgba(34,197,94,.8);
          }

          .health {
            margin-top: 28px;
            padding: 22px;
            text-align: left;
            border: 1px solid rgba(255,255,255,.09);
            border-radius: 16px;
            background: rgba(0,0,0,.18);
          }

          .health-label {
            color: #a1a1aa;
            font-size: 13px;
          }

          .health-value {
            margin-top: 9px;
            color: #4ade80;
            font-size: 25px;
            font-weight: 700;
          }

          footer {
            margin-top: 34px;
            color: #71717a;
            font-size: 11px;
            letter-spacing: 1.5px;
          }

          @media (max-width: 520px) {
            .card { padding: 42px 22px; }
          }
        </style>
      </head>
      <body>
        <main class="card">
          <div class="eyebrow">Food Delivery Backend</div>
          <h1>Tomato <span>Live</span></h1>
          <p class="description">
            Real-time delivery infrastructure. Monitoring API availability and system status.
          </p>

          <div class="status">
            <span class="dot"></span>
            System Operational
          </div>

          <section class="health">
            <div class="health-label">API Health Status</div>
            <div class="health-value">Healthy</div>
          </section>

          <footer>POWERED BY TYPESCRIPT · EXPRESS · REDIS · POSTGRESQL</footer>
        </main>
      </body>
    </html>
  `);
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







