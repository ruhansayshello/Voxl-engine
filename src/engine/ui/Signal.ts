/**
 * VOXL Engine — Zero-Dependency O(1) Reactive Signal System
 *
 * Replaces virtual-DOM frameworks (React) with direct, fine-grained subscriptions
 * so engine telemetry, timeline scrubbers, inspector controls, and in-game HUDs
 * update exact DOM nodes or WebGL uniforms with zero tree-diffing overhead.
 */

export type SignalSubscriber<T> = (value: T, prevValue: T) => void;
export type Unsubscribe = () => void;

export interface ReadonlySignal<out T> {
  readonly value: T;
  get(): T;
  subscribe(subscriber: (value: T, prevValue: T) => void, immediate?: boolean): Unsubscribe;
}

export class Signal<T> implements ReadonlySignal<T> {
  private _value: T;
  private _subscribers = new Set<SignalSubscriber<T>>();

  constructor(initialValue: T) {
    this._value = initialValue;
  }

  get value(): T {
    return this._value;
  }

  set value(next: T) {
    this.set(next);
  }

  get(): T {
    return this._value;
  }

  set(next: T): void {
    if (Object.is(this._value, next)) return;
    const prev = this._value;
    this._value = next;
    for (const sub of this._subscribers) {
      sub(next, prev);
    }
  }

  update(updater: (current: T) => T): void {
    this.set(updater(this._value));
  }

  /**
   * Subscribes to changes. If `immediate` is true (default), invokes subscriber immediately
   * with the current value so UI elements initialize and stay synced in one call.
   */
  subscribe(subscriber: SignalSubscriber<T>, immediate = true): Unsubscribe {
    this._subscribers.add(subscriber);
    if (immediate) {
      subscriber(this._value, this._value);
    }
    return () => {
      this._subscribers.delete(subscriber);
    };
  }

  get subscriberCount(): number {
    return this._subscribers.size;
  }

  clearSubscribers(): void {
    this._subscribers.clear();
  }
}

export function createSignal<T>(initialValue: T): Signal<T> {
  return new Signal<T>(initialValue);
}

/**
 * Creates a derived read-only Signal that recomputes whenever any source dependency changes.
 */
export function createComputed<T>(
  computeFn: () => T,
  dependencies: ReadonlyArray<Signal<any>>,
): { readonly signal: Signal<T>; dispose: Unsubscribe } {
  const derived = new Signal<T>(computeFn());
  const unsubs: Unsubscribe[] = [];

  const recompute = () => {
    derived.set(computeFn());
  };

  for (const dep of dependencies) {
    unsubs.push(dep.subscribe(recompute, false));
  }

  return {
    signal: derived,
    dispose: () => {
      for (const u of unsubs) u();
      derived.clearSubscribers();
    },
  };
}
