/**
 * DynamicResolutionScaler (Auto-DRS)
 *
 * Lightweight, zero-allocation adaptive resolution controller that smooths
 * frame time with an exponential moving average (EMA) and scales the internal
 * framebuffer pixel ratio down under GPU load (and smoothly back up when
 * headroom returns) with cooldown + hysteresis to prevent resize thrashing.
 */

export interface DynamicResolutionScalerOptions {
  /** Minimum internal scale multiplier (default: 0.55) */
  minScale?: number;
  /** Maximum internal scale multiplier (default: 1.0) */
  maxScale?: number;
  /** Starting scale multiplier (default: maxScale) */
  initialScale?: number;
  /** Target frame budget in milliseconds (default: 16.67 ms for 60 FPS) */
  targetFrameMs?: number;
  /** Scale decrement per step-down adjustment (default: 0.1) */
  stepDown?: number;
  /** Scale increment per step-up recovery (default: 0.05) */
  stepUp?: number;
  /** Trigger step-down when EMA > targetFrameMs * downThresholdRatio (default: 1.18) */
  downThresholdRatio?: number;
  /** Trigger step-up when EMA < targetFrameMs * upThresholdRatio (default: 0.78) */
  upThresholdRatio?: number;
  /** Minimum milliseconds between resolution changes (default: 750 ms) */
  cooldownMs?: number;
  /** EMA smoothing factor in (0, 1] (default: 0.14) */
  emaAlpha?: number;
  /** Consecutive over-budget samples required before stepping down (default: 5) */
  consecutiveDownSamples?: number;
  /** Consecutive under-budget samples required before stepping up (default: 14) */
  consecutiveUpSamples?: number;
}

export interface DynamicResolutionUpdateResult {
  scale: number;
  changed: boolean;
  emaFrameMs: number;
  direction: -1 | 0 | 1;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class DynamicResolutionScaler {
  private minScale: number;
  private maxScale: number;
  private currentScale: number;
  private targetFrameMs: number;
  private stepDown: number;
  private stepUp: number;
  private downThresholdRatio: number;
  private upThresholdRatio: number;
  private cooldownMs: number;
  private emaAlpha: number;
  private consecutiveDownSamples: number;
  private consecutiveUpSamples: number;

  private emaFrameMs: number;
  private initializedEma = false;
  private lastChangeMs = -Infinity;
  private overBudgetStreak = 0;
  private underBudgetStreak = 0;

  // Reusable zero-allocation result object
  private readonly _result: DynamicResolutionUpdateResult = {
    scale: 1,
    changed: false,
    emaFrameMs: 16.67,
    direction: 0,
  };

  constructor(options: DynamicResolutionScalerOptions = {}) {
    this.minScale = clamp(options.minScale ?? 0.55, 0.35, 1.0);
    this.maxScale = clamp(options.maxScale ?? 1.0, this.minScale, 2.0);
    this.currentScale = clamp(
      options.initialScale ?? this.maxScale,
      this.minScale,
      this.maxScale,
    );
    this.targetFrameMs = Math.max(4, options.targetFrameMs ?? 16.67);
    this.stepDown = clamp(options.stepDown ?? 0.1, 0.02, 0.35);
    this.stepUp = clamp(options.stepUp ?? 0.05, 0.01, 0.25);
    this.downThresholdRatio = Math.max(1.02, options.downThresholdRatio ?? 1.18);
    this.upThresholdRatio = clamp(options.upThresholdRatio ?? 0.78, 0.3, 0.98);
    this.cooldownMs = Math.max(100, options.cooldownMs ?? 750);
    this.emaAlpha = clamp(options.emaAlpha ?? 0.14, 0.02, 1.0);
    this.consecutiveDownSamples = Math.max(1, Math.round(options.consecutiveDownSamples ?? 5));
    this.consecutiveUpSamples = Math.max(1, Math.round(options.consecutiveUpSamples ?? 14));
    this.emaFrameMs = this.targetFrameMs;
  }

  getScale(): number {
    return this.currentScale;
  }

  getEmaFrameMs(): number {
    return this.emaFrameMs;
  }

  getTargetFrameMs(): number {
    return this.targetFrameMs;
  }

  setTargetFrameMs(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.targetFrameMs = Math.max(4, Math.min(100, ms));
  }

  setBounds(minScale: number, maxScale: number): void {
    this.minScale = clamp(minScale, 0.35, 1.0);
    this.maxScale = clamp(maxScale, this.minScale, 2.0);
    this.currentScale = clamp(this.currentScale, this.minScale, this.maxScale);
  }

  reset(scale = this.maxScale): void {
    this.currentScale = clamp(scale, this.minScale, this.maxScale);
    this.emaFrameMs = this.targetFrameMs;
    this.initializedEma = false;
    this.lastChangeMs = -Infinity;
    this.overBudgetStreak = 0;
    this.underBudgetStreak = 0;
  }

  /**
   * Feeds the latest frame duration (ms) and timestamp (ms) and returns the
   * recommended internal resolution multiplier. When `enabled` is false,
   * resets scale to `maxScale` and reports `changed` if it was scaled down.
   */
  update(
    frameMs: number,
    nowMs: number,
    enabled = true,
  ): DynamicResolutionUpdateResult {
    const out = this._result;
    out.changed = false;
    out.direction = 0;

    if (!enabled) {
      if (Math.abs(this.currentScale - this.maxScale) > 1e-4) {
        this.currentScale = this.maxScale;
        this.overBudgetStreak = 0;
        this.underBudgetStreak = 0;
        out.changed = true;
        out.direction = 1;
      }
      out.scale = this.currentScale;
      out.emaFrameMs = this.emaFrameMs;
      return out;
    }

    // Clamp outlier spikes (e.g. tab switch / breakpoint pause) so EMA stays stable
    const clampedFrame = Number.isFinite(frameMs) ? clamp(frameMs, 1, 200) : this.targetFrameMs;
    if (!this.initializedEma) {
      this.emaFrameMs = clampedFrame;
      this.initializedEma = true;
    } else {
      this.emaFrameMs += (clampedFrame - this.emaFrameMs) * this.emaAlpha;
    }

    const downThreshold = this.targetFrameMs * this.downThresholdRatio;
    const upThreshold = this.targetFrameMs * this.upThresholdRatio;

    if (this.emaFrameMs > downThreshold) {
      this.overBudgetStreak++;
      this.underBudgetStreak = 0;
    } else if (this.emaFrameMs < upThreshold) {
      this.underBudgetStreak++;
      this.overBudgetStreak = 0;
    } else {
      this.overBudgetStreak = 0;
      this.underBudgetStreak = 0;
    }

    const cooldownReady = nowMs - this.lastChangeMs >= this.cooldownMs;

    if (
      cooldownReady &&
      this.overBudgetStreak >= this.consecutiveDownSamples &&
      this.currentScale > this.minScale + 1e-4
    ) {
      // Larger drop if frame time is severely over budget (> 1.65x target)
      const drop =
        this.emaFrameMs > this.targetFrameMs * 1.65 ? this.stepDown * 1.5 : this.stepDown;
      const next = Number(clamp(this.currentScale - drop, this.minScale, this.maxScale).toFixed(2));
      if (Math.abs(next - this.currentScale) > 1e-4) {
        this.currentScale = next;
        this.lastChangeMs = nowMs;
        this.overBudgetStreak = 0;
        out.changed = true;
        out.direction = -1;
      }
    } else if (
      cooldownReady &&
      this.underBudgetStreak >= this.consecutiveUpSamples &&
      this.currentScale < this.maxScale - 1e-4
    ) {
      const next = Number(
        clamp(this.currentScale + this.stepUp, this.minScale, this.maxScale).toFixed(2),
      );
      if (Math.abs(next - this.currentScale) > 1e-4) {
        this.currentScale = next;
        this.lastChangeMs = nowMs;
        this.underBudgetStreak = 0;
        out.changed = true;
        out.direction = 1;
      }
    }

    out.scale = this.currentScale;
    out.emaFrameMs = this.emaFrameMs;
    return out;
  }
}
