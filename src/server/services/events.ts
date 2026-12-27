import { EventEmitter } from 'node:events';
import type { UserEvent } from '../../shared/schemas';

type Listener = (event: UserEvent, userId: string) => void;

/**
 * Publish and subscribe inside this copy of the app. Other copies do not hear it, so nothing may depend
 * on it alone: see watch.ts for how a page still learns of every change.
 */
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
