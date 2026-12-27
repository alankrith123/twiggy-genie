import { EventEmitter } from 'node:events';
import type { OrderStatus } from '../../shared/domain';

export type UserEvent = { type: 'cart' } | { type: 'order'; order_id: string; status: OrderStatus };

type Listener = (event: UserEvent, userId: string) => void;

/** In-process publish and subscribe. Enough for one server; a second one would need Redis or similar. */
export class EventBus {
  private readonly emitter = new EventEmitter().setMaxListeners(0);

  publish(userId: string, event: UserEvent) {
    this.emitter.emit(`user:${userId}`, event, userId);
    this.emitter.emit('all', event, userId);
  }

  subscribe(userId: string, listener: Listener): () => void {
    return this.on(`user:${userId}`, listener);
  }

  subscribeAll(listener: Listener): () => void {
    return this.on('all', listener);
  }

  private on(name: string, listener: Listener) {
    this.emitter.on(name, listener);
    return () => void this.emitter.off(name, listener);
  }
}
