import type { PatchPilotEvent } from "./types.js";

export class EventStream implements AsyncIterable<PatchPilotEvent> {
  readonly history: PatchPilotEvent[] = [];
  #queue: PatchPilotEvent[] = [];
  #waiters: Array<(result: IteratorResult<PatchPilotEvent>) => void> = [];
  #closed = false;
  #listeners = new Set<(event: PatchPilotEvent) => void>();

  constructor(initial: PatchPilotEvent[] = []) {
    this.history.push(...initial);
  }

  publish(event: PatchPilotEvent): void {
    if (this.#closed) return;
    this.history.push(event);
    for (const listener of this.#listeners) listener(event);
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ value: event, done: false });
    else this.#queue.push(event);
  }

  subscribe(listener: (event: PatchPilotEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close(): void {
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<PatchPilotEvent> {
    return {
      next: async () => {
        const event = this.#queue.shift();
        if (event) return { value: event, done: false };
        if (this.#closed) return { value: undefined, done: true };
        return new Promise<IteratorResult<PatchPilotEvent>>((resolve) => this.#waiters.push(resolve));
      },
    };
  }
}
