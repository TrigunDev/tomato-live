import { OrderStatus } from '@prisma/client';

const transitions: Record<OrderStatus, OrderStatus[]> = {
  PLACED: [OrderStatus.ACCEPTED, OrderStatus.CANCELLED],
  ACCEPTED: [OrderStatus.READY, OrderStatus.CANCELLED],
  READY: [OrderStatus.PICKED_UP, OrderStatus.CANCELLED],
  PICKED_UP: [OrderStatus.DELIVERED],
  DELIVERED: [],
  CANCELLED: []
};

export function canTransition(
  current: OrderStatus,
  next: OrderStatus
): boolean {
  return transitions[current]?.includes(next) ?? false;
}

export function allowedTransitions(current: OrderStatus): OrderStatus[] {
  return [...(transitions[current] ?? [])];
}

