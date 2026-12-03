import { Signal, type ReadonlySignal, type Unsubscribe } from './Signal.js';

export interface ComputedSignalHandle<out T> {
  readonly signal: ReadonlySignal<T>;
  dispose: Unsubscribe;
}

export type ReactiveLike<T> = ReadonlySignal<T> | ComputedSignalHandle<T>;
export type AnyTextSignal = ReactiveLike<string | number>;
export type AnyAttrSignal = ReactiveLike<string | number | boolean>;

export type DomChild =
  | Node
  | string
  | number
  | boolean
  | null
  | undefined
  | AnyTextSignal
  | DomChild[];

export type ReactiveStyleMap = {
  [K in keyof CSSStyleDeclaration]?: string | ReactiveLike<string>;
};

export interface DomElementProps {
  className?: string | ReactiveLike<string>;
  id?: string;
  'data-testid'?: string;
  title?: string;
  role?: string;
  ariaLabel?: string;
  ariaHidden?: boolean | 'true' | 'false';
  type?: string;
  href?: string;
  download?: string;
  value?: string | number | ReactiveLike<string | number>;
  min?: string | number;
  max?: string | number;
  step?: string | number;
  checked?: boolean | ReactiveLike<boolean>;
  selected?: boolean;
  placeholder?: string;
  htmlFor?: string;
  draggable?: boolean;
  dataset?: Record<string, string | ReactiveLike<string>>;
  attrs?: Record<string, string | number | boolean | AnyAttrSignal>;
  style?: ReactiveStyleMap;
  onClick?: (e: MouseEvent) => void;
  onInput?: (e: Event) => void;
  onChange?: (e: Event) => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  onDragStart?: (e: DragEvent) => void;
  onDragOver?: (e: DragEvent) => void;
  onDragLeave?: (e: DragEvent) => void;
  onDrop?: (e: DragEvent) => void;
  ref?: (el: HTMLElement) => void;
}

/**
 * Tracks active signal disposers inside a UI tree so calling `dispose()` cleans up all bindings.
 */
export class UILifecycleScope {
  private _disposers: Unsubscribe[] = [];

  track(unsub: Unsubscribe): void {
    this._disposers.push(unsub);
  }

  addCleanup(unsub: Unsubscribe): void {
    this._disposers.push(unsub);
  }

  subscribe<T>(
    sig: ReactiveLike<T>,
    fn: (val: T, prev: T) => void,
    immediate = false
  ): Unsubscribe {
    const resolved = unwrapSignal(sig, this);
    const unsub = resolved.subscribe(fn, immediate);
    this._disposers.push(unsub);
    return unsub;
  }

  dispose(): void {
    for (let i = 0; i < this._disposers.length; i++) {
      this._disposers[i]();
    }
    this._disposers.length = 0;
  }
}

function isSignal<T>(val: unknown): val is ReadonlySignal<T> {
  return val instanceof Signal;
}

function isComputedHandle<T>(val: unknown): val is ComputedSignalHandle<T> {
  return (
    typeof val === 'object' &&
    val !== null &&
    'signal' in val &&
    (val as ComputedSignalHandle<T>).signal instanceof Signal
  );
}

function isReactive<T>(val: unknown): val is ReactiveLike<T> {
  return isSignal<T>(val) || isComputedHandle<T>(val);
}

function unwrapSignal<T>(val: ReactiveLike<T>, scope?: UILifecycleScope): ReadonlySignal<T> {
  if (isComputedHandle<T>(val)) {
    scope?.track(val.dispose);
    return val.signal;
  }
  return val;
}

/**
 * Retained-mode zero-dependency DOM element factory integrated with VOXL `Signal<T>`.
 * Updates exact DOM text nodes, attributes, and classes directly without virtual-DOM diffing.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: DomElementProps | null,
  children?: DomChild | DomChild[],
  scope?: UILifecycleScope,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);

  if (props) {
    if (props.id !== undefined) node.id = props.id;
    if (props['data-testid'] !== undefined) node.setAttribute('data-testid', props['data-testid']);
    if (props.title !== undefined) node.title = props.title;
    if (props.role !== undefined) node.setAttribute('role', props.role);
    if (props.ariaLabel !== undefined) node.setAttribute('aria-label', props.ariaLabel);
    if (props.ariaHidden !== undefined) {
      const hiddenVal =
        props.ariaHidden === true || props.ariaHidden === 'true' ? 'true' : 'false';
      node.setAttribute('aria-hidden', hiddenVal);
    }
    if (props.type !== undefined) node.setAttribute('type', props.type);
    if (props.href !== undefined) node.setAttribute('href', props.href);
    if (props.download !== undefined) node.setAttribute('download', props.download);
    if (props.min !== undefined) node.setAttribute('min', String(props.min));
    if (props.max !== undefined) node.setAttribute('max', String(props.max));
    if (props.step !== undefined) node.setAttribute('step', String(props.step));
    if (props.placeholder !== undefined) node.setAttribute('placeholder', props.placeholder);
    if (props.htmlFor !== undefined) node.setAttribute('for', props.htmlFor);
    if (props.selected !== undefined) {
      if ('selected' in node) {
        (node as unknown as HTMLOptionElement).selected = props.selected;
      }
      if (props.selected) node.setAttribute('selected', '');
    }

    if (props.value !== undefined) {
      const applyVal = (v: string | number) => {
        if ('value' in node) {
          (node as unknown as HTMLInputElement).value = String(v);
        }
        node.setAttribute('value', String(v));
      };
      if (isReactive<string | number>(props.value)) {
        const sig = unwrapSignal(props.value, scope);
        const unsub = sig.subscribe(applyVal);
        scope?.track(unsub);
      } else {
        applyVal(props.value);
      }
    }

    if (props.checked !== undefined) {
      const applyChecked = (c: boolean) => {
        if ('checked' in node) {
          (node as unknown as HTMLInputElement).checked = c;
        }
        if (c) node.setAttribute('checked', '');
        else node.removeAttribute('checked');
      };
      if (isReactive<boolean>(props.checked)) {
        const sig = unwrapSignal(props.checked, scope);
        const unsub = sig.subscribe(applyChecked);
        scope?.track(unsub);
      } else {
        applyChecked(props.checked);
      }
    }

    if (props.className !== undefined) {
      if (isReactive<string>(props.className)) {
        const sig = unwrapSignal(props.className, scope);
        const unsub = sig.subscribe((cls) => {
          node.className = cls;
        });
        scope?.track(unsub);
      } else {
        node.className = props.className;
      }
    }

    if (props.dataset) {
      for (const [k, v] of Object.entries(props.dataset)) {
        if (isReactive<string>(v)) {
          const sig = unwrapSignal(v, scope);
          const unsub = sig.subscribe((val) => {
            node.dataset[k] = val;
          });
          scope?.track(unsub);
        } else {
          node.dataset[k] = v;
        }
      }
    }

    if (props.attrs) {
      for (const [k, v] of Object.entries(props.attrs)) {
        const applyAttr = (val: string | number | boolean) => {
          if (typeof val === 'boolean') {
            if (k === 'checked' && 'checked' in node) {
              (node as unknown as HTMLInputElement).checked = val;
            }
            if (k === 'disabled' && 'disabled' in node) {
              (node as unknown as HTMLButtonElement).disabled = val;
            }
            if (val) node.setAttribute(k, '');
            else node.removeAttribute(k);
          } else {
            if (k === 'value' && 'value' in node) {
              (node as unknown as HTMLInputElement).value = String(val);
            }
            node.setAttribute(k, String(val));
          }
        };

        if (isReactive<string | number | boolean>(v)) {
          const sig = unwrapSignal(v, scope);
          const unsub = sig.subscribe(applyAttr);
          scope?.track(unsub);
        } else {
          applyAttr(v);
        }
      }
    }

    if (props.style) {
      const styleObj = node.style as unknown as Record<string, string>;
      for (const [k, v] of Object.entries(props.style)) {
        if (v === undefined) continue;
        if (isReactive<string>(v)) {
          const sig = unwrapSignal(v, scope);
          const unsub = sig.subscribe((val) => {
            styleObj[k] = val;
          });
          scope?.track(unsub);
        } else {
          styleObj[k] = String(v);
        }
      }
    }

    if (props.draggable !== undefined) {
      node.draggable = props.draggable;
    }
    if (props.onClick) {
      const fn = props.onClick as EventListener;
      node.addEventListener('click', fn);
      scope?.track(() => node.removeEventListener('click', fn));
    }
    if (props.onInput) {
      const fn = props.onInput as EventListener;
      node.addEventListener('input', fn);
      scope?.track(() => node.removeEventListener('input', fn));
    }
    if (props.onChange) {
      const fn = props.onChange as EventListener;
      node.addEventListener('change', fn);
      scope?.track(() => node.removeEventListener('change', fn));
    }
    if (props.onKeyDown) {
      const fn = props.onKeyDown as EventListener;
      node.addEventListener('keydown', fn);
      scope?.track(() => node.removeEventListener('keydown', fn));
    }
    if (props.onDragStart) {
      const fn = props.onDragStart as EventListener;
      node.addEventListener('dragstart', fn);
      scope?.track(() => node.removeEventListener('dragstart', fn));
    }
    if (props.onDragOver) {
      const fn = props.onDragOver as EventListener;
      node.addEventListener('dragover', fn);
      scope?.track(() => node.removeEventListener('dragover', fn));
    }
    if (props.onDragLeave) {
      const fn = props.onDragLeave as EventListener;
      node.addEventListener('dragleave', fn);
      scope?.track(() => node.removeEventListener('dragleave', fn));
    }
    if (props.onDrop) {
      const fn = props.onDrop as EventListener;
      node.addEventListener('drop', fn);
      scope?.track(() => node.removeEventListener('drop', fn));
    }
    if (props.ref) {
      props.ref(node);
    }
  }

  const appendChildItem = (child: DomChild) => {
    if (child === null || child === undefined || typeof child === 'boolean') return;
    if (Array.isArray(child)) {
      for (let i = 0; i < child.length; i++) {
        appendChildItem(child[i]);
      }
      return;
    }
    if (isReactive<string | number>(child)) {
      const sig = unwrapSignal(child, scope);
      const textNode = document.createTextNode(String(sig.get()));
      node.appendChild(textNode);
      const unsub = sig.subscribe((val) => {
        textNode.nodeValue = String(val);
      }, false);
      scope?.track(unsub);
    } else if (child instanceof Node) {
      node.appendChild(child);
    } else {
      node.appendChild(document.createTextNode(String(child)));
    }
  };

  if (Array.isArray(children)) {
    for (let i = 0; i < children.length; i++) {
      appendChildItem(children[i]);
    }
  } else if (children !== undefined) {
    appendChildItem(children);
  }

  return node;
}
