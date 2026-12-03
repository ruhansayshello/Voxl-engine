import { Vector3 } from '../math/Vector3.js';
import type { RenderCameraLike } from '../renderers/WebGLRenderer.js';

export interface ScreenProjectionResult {
  /** Screen X coordinate in CSS pixels [0..viewportWidth] */
  x: number;
  /** Screen Y coordinate in CSS pixels [0..viewportHeight] */
  y: number;
  /** Normalized device Z in [-1..1] */
  ndcZ: number;
  /** True when the 3D point is in front of the camera near plane and inside the frustum Z range */
  visible: boolean;
}

export interface WorldHudMarker {
  id: string;
  label: string;
  sublabel?: string;
  worldPosition: Vector3;
  color?: string;
  /** Optional health bar ratio in [0..1] */
  healthRatio?: number;
  visible?: boolean;
}

const _projVec = new Vector3();

const HUD_STYLE_ID = 'voxl-hud-styles';
const HUD_DEFAULT_CSS = `
.voxl-world-marker {
  position: absolute;
  top: 0;
  left: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 4px 8px;
  border-radius: 6px;
  background: rgba(15, 19, 24, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #f3f4f6;
  font-size: 11px;
  line-height: 1.25;
  white-space: nowrap;
  pointer-events: none;
  will-change: transform;
}
.voxl-world-marker-title {
  font-weight: 600;
}
.voxl-world-marker-sub {
  font-size: 10px;
  opacity: 0.78;
}
.voxl-world-marker-hp {
  width: 56px;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.18);
  overflow: hidden;
  margin-top: 2px;
}
.voxl-world-marker-hp-fill {
  height: 100%;
  background: #22c55e;
  transition: width 120ms linear;
}
.voxl-hud-banner {
  position: absolute;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  padding: 8px 16px;
  border-radius: 8px;
  background: rgba(15, 19, 24, 0.88);
  border: 1px solid rgba(245, 158, 11, 0.45);
  color: #f9fafb;
  font-size: 13px;
  font-weight: 600;
  pointer-events: none;
  z-index: 10;
}
`;

function ensureHudStylesInjected(): void {
  if (typeof document === 'undefined' || !document.head) return;
  if (typeof document.getElementById === 'function' && document.getElementById(HUD_STYLE_ID)) {
    return;
  }
  const style = document.createElement('style');
  style.id = HUD_STYLE_ID;
  style.textContent = HUD_DEFAULT_CSS;
  document.head.appendChild(style);
}

/**
 * Projects a 3D world-space coordinate through a VOXL `PerspectiveCamera` or `OrthographicCamera`
 * into 2D screen pixel coordinates for zero-allocation in-game 3D HUD markers, health bars,
 * and gizmo handles.
 */
export function projectWorldToScreen(
  worldPos: Vector3,
  camera: RenderCameraLike,
  viewportWidth: number,
  viewportHeight: number,
  out: ScreenProjectionResult = { x: 0, y: 0, ndcZ: 0, visible: false },
): ScreenProjectionResult {
  _projVec.copy(worldPos).project(camera);

  const inFront = _projVec.z >= -1.0 && _projVec.z <= 1.0;
  const inBounds =
    inFront &&
    _projVec.x >= -1.15 &&
    _projVec.x <= 1.15 &&
    _projVec.y >= -1.15 &&
    _projVec.y <= 1.15;

  out.x = (_projVec.x * 0.5 + 0.5) * viewportWidth;
  out.y = (-_projVec.y * 0.5 + 0.5) * viewportHeight;
  out.ndcZ = _projVec.z;
  out.visible = inBounds;
  return out;
}

interface MarkerDomNode {
  root: HTMLDivElement;
  titleEl: HTMLSpanElement;
  subEl: HTMLSpanElement;
  hpTrackEl: HTMLDivElement;
  hpFillEl: HTMLDivElement;
  // Cached DOM state to eliminate redundant per-frame style writes & template allocations
  lastDisplay: string;
  lastX10: number;
  lastY10: number;
  lastColor: string;
  lastTitle: string;
  lastSub: string;
  lastSubDisplay: string;
  lastHpDisplay: string;
  lastHpWidth10: number;
  lastHpBg: string;
}

/**
 * InGameHud — Engine-integrated spatial & screen-space HUD manager.
 *
 * Bridges the 3D `WebGLRenderer` camera and `VoxelWorld` state with screen-space markers
 * (3D actor tags, health bars, floating telemetry pins, banners, and game variables) inside a single
 * synchronized frame step.
 *
 * Optimizations:
 * - Caches viewport dimensions on `mount()` and `window.resize` to prevent layout thrashing inside `rAF`.
 * - Dirty-checks marker `transform`, `display`, `color`, `textContent`, and health bar styles so
 *   stationary markers incur zero DOM mutations and zero string allocations per frame.
 */
export class InGameHud {
  public readonly markers = new Map<string, WorldHudMarker>();
  public readonly variables = new Map<string, number | string>();
  public bannerMessage: string | null = null;

  /** Cached viewport dimensions updated on `mount()`, `window.resize`, or `setViewportSize()`. */
  public viewportWidth = 0;
  public viewportHeight = 0;

  /** Diagnostics: number of `style.transform` & total style mutations written during the last `syncWithCamera()`. */
  public transformWritesLastFrame = 0;
  public styleWritesLastFrame = 0;

  private _markerNodes = new Map<string, MarkerDomNode>();
  private _bannerEl: HTMLDivElement | null = null;
  private _lastBannerDisplay = '';
  private _lastBannerText: string | null = null;
  private _container: HTMLElement | null = null;
  private _projScratch: ScreenProjectionResult = { x: 0, y: 0, ndcZ: 0, visible: false };
  private _onWindowResize: (() => void) | null = null;

  mount(container: HTMLElement): void {
    this._detachResizeListener();
    ensureHudStylesInjected();
    this._container = container;
    this._markerNodes.clear();
    this._bannerEl = null;
    this._lastBannerDisplay = '';
    this._lastBannerText = null;
    container.innerHTML = '';
    this._refreshCachedViewport();
    this._attachResizeListener();
    this._syncBannerDom();
  }

  /** Manually update cached viewport dimensions (e.g. from a ResizeObserver or custom canvas size). */
  setViewportSize(width: number, height: number): void {
    this.viewportWidth = Math.max(0, width);
    this.viewportHeight = Math.max(0, height);
  }

  private _refreshCachedViewport(): void {
    if (typeof window !== 'undefined') {
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (typeof w === 'number' && w > 0) this.viewportWidth = w;
      if (typeof h === 'number' && h > 0) this.viewportHeight = h;
    }
  }

  private _attachResizeListener(): void {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    this._onWindowResize = () => {
      this._refreshCachedViewport();
    };
    window.addEventListener('resize', this._onWindowResize);
  }

  private _detachResizeListener(): void {
    if (
      this._onWindowResize !== null &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('resize', this._onWindowResize);
    }
    this._onWindowResize = null;
  }

  setBanner(message: string | null): void {
    this.bannerMessage = message;
    this._syncBannerDom();
  }

  private _syncBannerDom(): void {
    if (!this._container || typeof document === 'undefined') return;
    if (!this.bannerMessage) {
      if (this._bannerEl && this._lastBannerDisplay !== 'none') {
        this._bannerEl.style.display = 'none';
        this._lastBannerDisplay = 'none';
        this.styleWritesLastFrame++;
      }
      return;
    }
    if (!this._bannerEl) {
      const el = document.createElement('div');
      el.className = 'voxl-hud-banner';
      this._container.appendChild(el);
      this._bannerEl = el;
      this._lastBannerDisplay = '';
      this._lastBannerText = null;
    }
    if (this._lastBannerDisplay !== 'block') {
      this._bannerEl.style.display = 'block';
      this._lastBannerDisplay = 'block';
      this.styleWritesLastFrame++;
    }
    if (this._lastBannerText !== this.bannerMessage) {
      this._bannerEl.textContent = this.bannerMessage;
      this._lastBannerText = this.bannerMessage;
    }
  }

  setMarker(marker: WorldHudMarker): void {
    this.markers.set(marker.id, marker);
  }

  removeMarker(id: string): void {
    this.markers.delete(id);
    const dom = this._markerNodes.get(id);
    if (dom) {
      dom.root.remove();
      this._markerNodes.delete(id);
    }
  }

  clearMarkers(): void {
    this.markers.clear();
    for (const dom of this._markerNodes.values()) {
      dom.root.remove();
    }
    this._markerNodes.clear();
  }

  setVariable(name: string, value: number | string): void {
    this.variables.set(name, value);
  }

  getVariable(name: string): number | string | undefined {
    return this.variables.get(name);
  }

  /**
   * Synchronizes all 3D world-space markers and banner state with the current camera
   * view & projection matrix. Called right after `renderer.render(scene, camera)` in the engine loop.
   *
   * `viewportWidth` and `viewportHeight` are optional: when omitted, the dimensions cached on
   * `mount()` / `window.resize` are used with zero layout reads.
   */
  syncWithCamera(
    camera: RenderCameraLike,
    viewportWidth?: number,
    viewportHeight?: number,
  ): void {
    this.transformWritesLastFrame = 0;
    this.styleWritesLastFrame = 0;

    if (!this._container) return;

    const vpW = viewportWidth !== undefined ? viewportWidth : this.viewportWidth;
    const vpH = viewportHeight !== undefined ? viewportHeight : this.viewportHeight;

    this._syncBannerDom();

    for (const [id, marker] of this.markers.entries()) {
      let dom = this._markerNodes.get(id);
      if (!dom && typeof document !== 'undefined') {
        const root = document.createElement('div');
        root.className = 'voxl-world-marker';
        root.dataset.markerId = id;

        const titleEl = document.createElement('span');
        titleEl.className = 'voxl-world-marker-title';
        const subEl = document.createElement('span');
        subEl.className = 'voxl-world-marker-sub';

        const hpTrackEl = document.createElement('div');
        hpTrackEl.className = 'voxl-world-marker-hp';
        const hpFillEl = document.createElement('div');
        hpFillEl.className = 'voxl-world-marker-hp-fill';
        hpTrackEl.appendChild(hpFillEl);

        root.appendChild(titleEl);
        root.appendChild(subEl);
        root.appendChild(hpTrackEl);
        this._container.appendChild(root);
        dom = {
          root,
          titleEl,
          subEl,
          hpTrackEl,
          hpFillEl,
          lastDisplay: '',
          lastX10: Number.NaN,
          lastY10: Number.NaN,
          lastColor: '',
          lastTitle: '',
          lastSub: '',
          lastSubDisplay: '',
          lastHpDisplay: '',
          lastHpWidth10: -1,
          lastHpBg: '',
        };
        this._markerNodes.set(id, dom);
      }

      if (!dom) continue;

      if (marker.visible === false) {
        if (dom.lastDisplay !== 'none') {
          dom.root.style.display = 'none';
          dom.lastDisplay = 'none';
          this.styleWritesLastFrame++;
        }
        continue;
      }

      const proj = projectWorldToScreen(
        marker.worldPosition,
        camera,
        vpW,
        vpH,
        this._projScratch,
      );

      if (!proj.visible) {
        if (dom.lastDisplay !== 'none') {
          dom.root.style.display = 'none';
          dom.lastDisplay = 'none';
          this.styleWritesLastFrame++;
        }
        continue;
      }

      if (dom.lastDisplay !== 'flex') {
        dom.root.style.display = 'flex';
        dom.lastDisplay = 'flex';
        this.styleWritesLastFrame++;
      }

      // Dirty-check quantized 0.1px screen coordinates before allocating/writing CSS transform
      const x10 = Math.round(proj.x * 10);
      const y10 = Math.round(proj.y * 10);
      if (x10 !== dom.lastX10 || y10 !== dom.lastY10) {
        dom.root.style.transform = `translate3d(${(x10 * 0.1).toFixed(1)}px, ${(y10 * 0.1).toFixed(1)}px, 0) translate(-50%, -100%)`;
        dom.lastX10 = x10;
        dom.lastY10 = y10;
        this.transformWritesLastFrame++;
        this.styleWritesLastFrame++;
      }

      const nextColor = marker.color ?? '';
      if (nextColor !== dom.lastColor) {
        dom.root.style.borderColor = nextColor;
        dom.titleEl.style.color = nextColor;
        dom.lastColor = nextColor;
        this.styleWritesLastFrame += 2;
      }

      if (dom.lastTitle !== marker.label) {
        dom.titleEl.textContent = marker.label;
        dom.lastTitle = marker.label;
      }

      const nextSub = marker.sublabel ?? '';
      if (dom.lastSub !== nextSub) {
        dom.subEl.textContent = nextSub;
        dom.lastSub = nextSub;
      }
      const nextSubDisplay = nextSub ? 'inline' : 'none';
      if (dom.lastSubDisplay !== nextSubDisplay) {
        dom.subEl.style.display = nextSubDisplay;
        dom.lastSubDisplay = nextSubDisplay;
        this.styleWritesLastFrame++;
      }

      if (typeof marker.healthRatio === 'number' && Number.isFinite(marker.healthRatio)) {
        const clamped = Math.max(0, Math.min(1, marker.healthRatio));
        if (dom.lastHpDisplay !== 'block') {
          dom.hpTrackEl.style.display = 'block';
          dom.lastHpDisplay = 'block';
          this.styleWritesLastFrame++;
        }
        const width10 = Math.round(clamped * 1000);
        if (width10 !== dom.lastHpWidth10) {
          dom.hpFillEl.style.width = `${(width10 * 0.1).toFixed(1)}%`;
          dom.lastHpWidth10 = width10;
          this.styleWritesLastFrame++;
        }
        const nextHpBg =
          marker.color ?? (clamped > 0.5 ? '#22c55e' : clamped > 0.25 ? '#f59e0b' : '#ef4444');
        if (nextHpBg !== dom.lastHpBg) {
          dom.hpFillEl.style.backgroundColor = nextHpBg;
          dom.lastHpBg = nextHpBg;
          this.styleWritesLastFrame++;
        }
      } else if (dom.lastHpDisplay !== 'none') {
        dom.hpTrackEl.style.display = 'none';
        dom.lastHpDisplay = 'none';
        this.styleWritesLastFrame++;
      }
    }
  }

  dispose(): void {
    this._detachResizeListener();
    this.clearMarkers();
    if (this._bannerEl) {
      this._bannerEl.remove();
      this._bannerEl = null;
    }
    this._lastBannerDisplay = '';
    this._lastBannerText = null;
    this.bannerMessage = null;
    this.variables.clear();
    this._container = null;
  }
}
