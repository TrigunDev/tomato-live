import { OrderStatus } from '@prisma/client';
import { allowedTransitions, canTransition } from '../src/services/order-state';

describe('Tomato Live order state machine', () => {
  it('allows only the documented transitions', () => {
    expect(allowedTransitions(OrderStatus.PLACED)).toEqual([
      OrderStatus.ACCEPTED,
      OrderStatus.CANCELLED
    ]);

    expect(allowedTransitions(OrderStatus.ACCEPTED)).toEqual([
      OrderStatus.READY,
      OrderStatus.CANCELLED
    ]);

    expect(allowedTransitions(OrderStatus.READY)).toEqual([
      OrderStatus.PICKED_UP,
      OrderStatus.CANCELLED
    ]);

    expect(allowedTransitions(OrderStatus.PICKED_UP)).toEqual([
      OrderStatus.DELIVERED
    ]);

    expect(allowedTransitions(OrderStatus.DELIVERED)).toEqual([]);
    expect(allowedTransitions(OrderStatus.CANCELLED)).toEqual([]);
  });

  it('rejects illegal transitions', () => {
    expect(canTransition(OrderStatus.PLACED, OrderStatus.READY)).toBe(false);
    expect(canTransition(OrderStatus.PLACED, OrderStatus.DELIVERED)).toBe(false);
    expect(canTransition(OrderStatus.ACCEPTED, OrderStatus.PICKED_UP)).toBe(false);
    expect(canTransition(OrderStatus.READY, OrderStatus.DELIVERED)).toBe(false);
    expect(canTransition(OrderStatus.PICKED_UP, OrderStatus.CANCELLED)).toBe(false);
    expect(canTransition(OrderStatus.DELIVERED, OrderStatus.CANCELLED)).toBe(false);
    expect(canTransition(OrderStatus.CANCELLED, OrderStatus.READY)).toBe(false);
  });

  it('allows valid transitions', () => {
    expect(canTransition(OrderStatus.PLACED, OrderStatus.CANCELLED)).toBe(true);
    expect(canTransition(OrderStatus.ACCEPTED, OrderStatus.READY)).toBe(true);
    expect(canTransition(OrderStatus.READY, OrderStatus.PICKED_UP)).toBe(true);
    expect(canTransition(OrderStatus.PICKED_UP, OrderStatus.DELIVERED)).toBe(true);
  });
});

