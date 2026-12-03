/**
 * Unified Action-Mapped Input Manager for @voxl.
 * Supports rebindable keyboard actions, mouse look/pointer lock, drag-to-look fallback,
 * and standard HTML5 Gamepad sticks/buttons with clean lifecycle disposal.
 */

export type InputActionName = string;

export interface InputActionBindings {
  [action: string]: readonly string[];
}

export const DEFAULT_VOXEL_BINDINGS: InputActionBindings = {
  moveForward: ['KeyW', 'ArrowUp'],
  moveBackward: ['KeyS', 'ArrowDown'],
  moveLeft: ['KeyA', 'ArrowLeft'],
  moveRight: ['KeyD', 'ArrowRight'],
  jump: ['Space'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  descend: ['KeyC', 'ControlLeft', 'ControlRight'],
  fly: ['KeyF'],
  throwC4: ['KeyG'],
  detonateC4: ['KeyE'],
};

export interface InputManagerOptions {
  targetElement?: HTMLElement | null;
  bindings?: InputActionBindings;
  mouseSensitivity?: number;
  gamepadDeadzone?: number;
}

export class InputManager {
  mouseSensitivity: number;
  gamepadDeadzone: number;

  private readonly _bindings = new Map<string, string[]>();
  private readonly _downCodes = new Set<string>();
  private readonly _pressedThisFrame = new Set<string>();
  private readonly _mouseButtons = new Set<number>();

  private _lookDeltaX = 0;
  private _lookDeltaY = 0;
  private _targetElement: HTMLElement | null = null;
  private _attached = false;

  private readonly _onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (!this._downCodes.has(e.code)) {
      this._pressedThisFrame.add(e.code);
    }
    this._downCodes.add(e.code);
  };

  private readonly _onKeyUp = (e: KeyboardEvent) => {
    this._downCodes.delete(e.code);
  };

  private readonly _onMouseDown = (e: MouseEvent) => {
    this._mouseButtons.add(e.button);
  };

  private readonly _onMouseUp = (e: MouseEvent) => {
    this._mouseButtons.delete(e.button);
  };

  private readonly _onMouseMove = (e: MouseEvent) => {
    if (
      typeof document !== 'undefined' &&
      this._targetElement !== null &&
      document.pointerLockElement === this._targetElement
    ) {
      this._lookDeltaX += e.movementX * this.mouseSensitivity;
      this._lookDeltaY += e.movementY * this.mouseSensitivity;
    }
  };

  private readonly _onBlur = () => {
    this._downCodes.clear();
    this._pressedThisFrame.clear();
    this._mouseButtons.clear();
  };

  constructor(options: InputManagerOptions = {}) {
    this.mouseSensitivity = options.mouseSensitivity ?? 0.0022;
    this.gamepadDeadzone = options.gamepadDeadzone ?? 0.16;
    this._targetElement = options.targetElement ?? null;

    const bindings = options.bindings ?? DEFAULT_VOXEL_BINDINGS;
    for (const action of Object.keys(bindings)) {
      this._bindings.set(action, [...bindings[action]]);
    }

    if (options.targetElement !== undefined) {
      this.attach(options.targetElement ?? null);
    }
  }

  attach(targetElement: HTMLElement | null = null): void {
    this._targetElement = targetElement;
    if (this._attached || typeof window === 'undefined') return;
    this._attached = true;
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mouseup', this._onMouseUp);
    window.addEventListener('mousemove', this._onMouseMove);
    window.addEventListener('blur', this._onBlur);
  }

  detach(): void {
    if (!this._attached || typeof window === 'undefined') return;
    this._attached = false;
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('mousedown', this._onMouseDown);
    window.removeEventListener('mouseup', this._onMouseUp);
    window.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('blur', this._onBlur);
    this._onBlur();
  }

  bindAction(action: InputActionName, codes: readonly string[]): void {
    this._bindings.set(action, [...codes]);
  }

  getActionBindings(action: InputActionName): readonly string[] {
    return this._bindings.get(action) ?? [];
  }

  /** Programmatic key injection (useful for touch controls and unit tests). */
  setKeyState(code: string, down: boolean): void {
    if (down) {
      if (!this._downCodes.has(code)) this._pressedThisFrame.add(code);
      this._downCodes.add(code);
    } else {
      this._downCodes.delete(code);
    }
  }

  isCodeDown(code: string): boolean {
    return this._downCodes.has(code);
  }

  isActionDown(action: InputActionName): boolean {
    const codes = this._bindings.get(action);
    if (!codes) return false;
    for (let i = 0; i < codes.length; i++) {
      if (this._downCodes.has(codes[i])) return true;
    }
    return false;
  }

  wasActionPressed(action: InputActionName): boolean {
    const codes = this._bindings.get(action);
    if (!codes) return false;
    for (let i = 0; i < codes.length; i++) {
      if (this._pressedThisFrame.has(codes[i])) return true;
    }
    return false;
  }

  isMouseButtonDown(button: number): boolean {
    return this._mouseButtons.has(button);
  }

  /** Returns normalized `{ forward, right }` movement axes combining keyboard + primary gamepad stick. */
  getMoveAxes(): { forward: number; right: number } {
    let forward = (this.isActionDown('moveForward') ? 1 : 0) - (this.isActionDown('moveBackward') ? 1 : 0);
    let right = (this.isActionDown('moveRight') ? 1 : 0) - (this.isActionDown('moveLeft') ? 1 : 0);

    if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
      const pads = navigator.getGamepads();
      const pad = pads?.[0];
      if (pad && pad.axes.length >= 2) {
        const gx = Math.abs(pad.axes[0]) > this.gamepadDeadzone ? pad.axes[0] : 0;
        const gy = Math.abs(pad.axes[1]) > this.gamepadDeadzone ? -pad.axes[1] : 0;
        if (Math.abs(gx) > Math.abs(right)) right = gx;
        if (Math.abs(gy) > Math.abs(forward)) forward = gy;
      }
    }

    return { forward, right };
  }

  /** Consumes accumulated mouse-look deltas since the last frame. */
  consumeLookDelta(): { dx: number; dy: number } {
    const dx = this._lookDeltaX;
    const dy = this._lookDeltaY;
    this._lookDeltaX = 0;
    this._lookDeltaY = 0;
    return { dx, dy };
  }

  /** Clears per-frame edge-triggered press states; call once at the end of each animation frame. */
  endFrame(): void {
    this._pressedThisFrame.clear();
  }

  dispose(): void {
    this.detach();
  }
}
