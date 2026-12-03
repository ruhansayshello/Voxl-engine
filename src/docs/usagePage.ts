import { createComputed, createSignal, el, UILifecycleScope } from '../engine/ui';
import {
  ARCHITECTURE_LAYERS,
  ENGINE_API_MODULES,
  ENGINE_CATEGORIES,
  QUICK_START_STEPS,
  filterApiModules,
  type EngineModuleCategory,
  type EngineModuleDoc,
} from './apiCatalog';
import {
  mountVoxlLivePreview,
  type LivePreviewController,
  type PreviewShaderMode,
} from './livePreview';
import {
  mountMicroVoxelPlayground,
  type MicroVoxelPlaygroundController,
} from './microVoxelPlayground';

function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function buildCopyButton(code: string, accessibleName: string, scope: UILifecycleScope): HTMLButtonElement {
  const label = createSignal('Copy');
  let timer: ReturnType<typeof setTimeout> | null = null;

  scope.addCleanup(() => {
    if (timer) clearTimeout(timer);
  });

  const btnClass = createComputed(
    () => (label.value === 'Copied' ? 'copy-btn copied' : 'copy-btn'),
    [label]
  );

  return el(
    'button',
    {
      type: 'button',
      className: btnClass,
      ariaLabel: accessibleName,
      onClick: () => {
        void copyText(code).then(() => {
          label.value = 'Copied';
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            label.value = 'Copy';
            timer = null;
          }, 1600);
        });
      },
    },
    label,
    scope
  );
}

function buildCodeBlock(
  code: string,
  filename: string,
  copyAriaLabel: string,
  scope: UILifecycleScope
): HTMLElement {
  return el(
    'div',
    { className: 'code-block' },
    [
      el('div', { className: 'code-block-header' }, [
        el('span', { className: 'code-filename font-mono' }, filename),
        buildCopyButton(code, copyAriaLabel, scope),
      ]),
      el('pre', { className: 'code-pre font-mono' }, [el('code', null, code)]),
    ],
    scope
  );
}

function buildModuleCard(mod: EngineModuleDoc, scope: UILifecycleScope): HTMLElement {
  return el(
    'article',
    { className: 'module-card', 'data-testid': `module-card-${mod.id}` },
    [
      el('div', { className: 'module-card-head' }, [
        el('h3', { className: 'module-card-title' }, mod.name),
        el('div', { className: 'meta-line font-mono' }, [
          el('span', null, mod.category),
          el('span', { ariaHidden: true }, '·'),
          el('span', { className: 'truncate' }, mod.path),
        ]),
      ]),
      el('p', { className: 'module-card-summary' }, mod.summary),
      el('div', { className: 'module-exports' }, [
        el('span', { className: 'module-exports-label' }, 'Exports: '),
        el('span', { className: 'font-mono module-exports-list' }, mod.exports.join(' · ')),
      ]),
      buildCodeBlock(mod.snippet, 'example.ts', `Copy ${mod.name} example`, scope),
    ],
    scope
  );
}

export function mountUsagePage(root: HTMLElement): () => void {
  const scope = new UILifecycleScope();
  root.innerHTML = '';

  const activeCategory = createSignal<EngineModuleCategory>('all');
  const searchQuery = createSignal('');
  const activeShader = createSignal<PreviewShaderMode>('potato');
  const meshReadout = createSignal('1 draw call · initializing preview');

  let previewController: LivePreviewController | null = null;
  let playgroundController: MicroVoxelPlaygroundController | null = null;
  let searchInputEl: HTMLInputElement | null = null;
  let modulesGridEl: HTMLElement | null = null;
  let moduleCardsScope: UILifecycleScope | null = null;

  const openPlayground = (): void => {
    if (playgroundController) return;
    playgroundController = mountMicroVoxelPlayground(document.body, () => {
      playgroundController?.dispose();
      playgroundController = null;
    });
  };

  const filteredModules = createComputed(
    () => filterApiModules(ENGINE_API_MODULES, activeCategory.value, searchQuery.value),
    [activeCategory, searchQuery]
  );

  const countText = createComputed(() => {
    const count = filteredModules.signal.value.length;
    return `${count} of ${ENGINE_API_MODULES.length} modules`;
  }, [filteredModules.signal]);

  const scrollToSection = (id: string): void => {
    const target = document.getElementById(id);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const resetFilters = (): void => {
    activeCategory.value = 'all';
    searchQuery.value = '';
    if (searchInputEl) {
      searchInputEl.value = '';
      searchInputEl.focus();
    }
  };

  const renderModuleCards = (modules: EngineModuleDoc[]): void => {
    if (!modulesGridEl) return;
    moduleCardsScope?.dispose();
    moduleCardsScope = new UILifecycleScope();
    modulesGridEl.innerHTML = '';

    if (modules.length === 0) {
      modulesGridEl.appendChild(
        el(
          'div',
          { className: 'empty-state', 'data-testid': 'api-empty-state' },
          [
            el('h3', { className: 'empty-state-title' }, 'No matching engine modules'),
            el(
              'p',
              { className: 'empty-state-text' },
              'Try searching by an exported symbol like VoxelWorld, WebGLRenderer, or InGameHud.'
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn-secondary',
                onClick: resetFilters,
              },
              'Reset Filters'
            ),
          ],
          moduleCardsScope
        )
      );
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const mod of modules) {
      fragment.appendChild(buildModuleCard(mod, moduleCardsScope));
    }
    modulesGridEl.appendChild(fragment);
  };

  // 3-Zone Top Bar Contract: Brand wordmark — 4 single-line links — 1 primary CTA
  const topBar = el(
    'header',
    { className: 'topbar' },
    [
      el('div', { className: 'topbar-inner' }, [
        el('a', { href: '#top', className: 'brand-wordmark' }, 'VOXL'),
        el('nav', { className: 'topbar-nav', ariaLabel: 'Primary navigation' }, [
          el('a', { href: '#quick-start', className: 'nav-link' }, 'Quick Start'),
          el('a', { href: '#live-preview', className: 'nav-link' }, 'Live Preview'),
          el('a', { href: '#api-reference', className: 'nav-link' }, 'API Reference'),
          el('a', { href: '#architecture', className: 'nav-link' }, 'Architecture'),
        ]),
        el('div', { className: 'topbar-action' }, [
          el(
            'button',
            {
              type: 'button',
              className: 'btn-primary',
              'data-testid': 'launch-playground-topbar',
              onClick: openPlayground,
            },
            'Play 5cm Sandbox'
          ),
        ]),
      ]),
    ],
    scope
  );

  // Shader mode buttons for the live VOXL WebGL2 preview
  const shaderModes: ReadonlyArray<{ id: PreviewShaderMode; label: string }> = [
    { id: 'potato', label: 'Stylized' },
    { id: 'lambert', label: 'Lambert' },
    { id: 'wireframe', label: 'Wireframe' },
  ];

  const shaderButtons = shaderModes.map((mode) => {
    const cls = createComputed(
      () => (activeShader.value === mode.id ? 'seg-btn active' : 'seg-btn'),
      [activeShader]
    );
    const pressed = createComputed(
      () => (activeShader.value === mode.id ? 'true' : 'false'),
      [activeShader]
    );
    return el(
      'button',
      {
        type: 'button',
        className: cls,
        attrs: { 'aria-pressed': pressed },
        onClick: () => {
          activeShader.value = mode.id;
          previewController?.setShaderMode(mode.id);
        },
      },
      mode.label,
      scope
    );
  });

  // Hero Section: 2-column split pairing usage overview with live VOXL WebGL2 canvas
  let previewMountEl: HTMLElement | null = null;

  const heroSection = el(
    'section',
    { id: 'top', className: 'section hero-section' },
    [
      el('div', { className: 'container hero-grid' }, [
        el('div', { className: 'hero-copy' }, [
          el('h1', { className: 'hero-title' }, 'Pure WebGL2 & WebGPU voxel engine'),
          el(
            'p',
            { className: 'hero-lead' },
            'VOXL is a standalone, zero-dependency TypeScript engine for voxel worlds, single-draw-call chunk batching, custom shaders, post-processing, and reactive in-game HUDs. Import directly from @voxl or src/engine with no editor or studio layer in the way.'
          ),
          el('div', { className: 'meta-line hero-meta' }, [
            el('span', null, 'Zero runtime dependencies'),
            el('span', { ariaHidden: true }, '·'),
            el('span', null, 'WebGL2 & WebGPU'),
            el('span', { ariaHidden: true }, '·'),
            el('span', null, '13 core modules'),
          ]),
          el('div', { className: 'hero-actions' }, [
            el(
              'button',
              {
                type: 'button',
                className: 'btn-primary',
                'data-testid': 'launch-playground-hero',
                onClick: openPlayground,
              },
              'Play 5cm Sandbox'
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn-secondary',
                onClick: () => scrollToSection('quick-start'),
              },
              'Read Quick Start'
            ),
            el(
              'a',
              { href: '#api-reference', className: 'text-link' },
              'Explore API Reference'
            ),
          ]),
          el('div', { className: 'hero-import-card' }, [
            el('div', { className: 'hero-import-label' }, 'Single entry point (also exposed as window.VOXL)'),
            buildCodeBlock(
              `import { VoxelWorld, buildVoxelChunkGeometry, ChunkBatchRenderer, WebGLRenderer } from '@voxl';`,
              'import.ts',
              'Copy VOXL import statement',
              scope
            ),
          ]),
        ]),
        el('div', { id: 'live-preview', className: 'preview-panel' }, [
          el('div', {
            className: 'preview-stage',
            ref: (node) => {
              previewMountEl = node;
            },
          }),
          el('div', { className: 'preview-toolbar' }, [
            el('div', { className: 'seg-group', role: 'group', ariaLabel: 'Preview shading mode' }, shaderButtons),
            el(
              'button',
              {
                type: 'button',
                className: 'btn-quiet',
                onClick: () => previewController?.resetCamera(),
              },
              'Reset View'
            ),
          ]),
          el('div', { className: 'preview-caption' }, [
            el('span', { className: 'font-mono', 'data-testid': 'preview-stats' }, meshReadout, scope),
            el('span', { className: 'preview-hint' }, 'Drag to orbit · Scroll to zoom'),
          ]),
        ]),
      ]),
    ],
    scope
  );

  // Section 1: Quick Start Walkthrough
  const quickStartSection = el(
    'section',
    { id: 'quick-start', className: 'section section-bordered' },
    [
      el('div', { className: 'container' }, [
        el('div', { className: 'section-header' }, [
          el('h2', { className: 'section-title' }, 'Quick Start'),
          el(
            'p',
            { className: 'section-lead' },
            'Go from an empty canvas to a face-culled, single-draw-call voxel terrain scene in three steps.'
          ),
        ]),
        el(
          'div',
          { className: 'steps-stack' },
          QUICK_START_STEPS.map((step) =>
            el(
              'div',
              { className: 'step-row' },
              [
                el('div', { className: 'step-info' }, [
                  el('h3', { className: 'step-heading' }, `${step.number}. ${step.title}`),
                  el('p', { className: 'step-desc' }, step.description),
                ]),
                el('div', { className: 'step-code' }, [
                  buildCodeBlock(
                    step.code,
                    `step-${step.number}.ts`,
                    `Copy step ${step.number} code`,
                    scope
                  ),
                ]),
              ],
              scope
            )
          )
        ),
      ]),
    ],
    scope
  );

  // Section 2: Filterable Core API Reference
  const categoryButtons = ENGINE_CATEGORIES.map((cat) => {
    const cls = createComputed(
      () => (activeCategory.value === cat.id ? 'seg-btn active' : 'seg-btn'),
      [activeCategory]
    );
    const pressed = createComputed(
      () => (activeCategory.value === cat.id ? 'true' : 'false'),
      [activeCategory]
    );
    return el(
      'button',
      {
        type: 'button',
        className: cls,
        attrs: { 'aria-pressed': pressed },
        onClick: () => {
          activeCategory.value = cat.id;
        },
      },
      cat.label,
      scope
    );
  });

  const apiSection = el(
    'section',
    { id: 'api-reference', className: 'section section-bordered' },
    [
      el('div', { className: 'container' }, [
        el('div', { className: 'section-header' }, [
          el('h2', { className: 'section-title' }, 'Core API Reference'),
          el(
            'p',
            { className: 'section-lead' },
            'Browse every module exported by the base VOXL engine and copy ready-to-run TypeScript examples.'
          ),
        ]),
        el('div', { className: 'api-controls' }, [
          el('div', { className: 'seg-group', role: 'group', ariaLabel: 'Filter modules by subsystem' }, categoryButtons),
          el('div', { className: 'api-search-wrap' }, [
            el('label', { htmlFor: 'api-search-input', className: 'sr-only' }, 'Search engine modules and symbols'),
            el('input', {
              id: 'api-search-input',
              type: 'search',
              className: 'search-input',
              placeholder: 'Filter by module or symbol...',
              onInput: (e) => {
                searchQuery.value = (e.target as HTMLInputElement).value;
              },
              ref: (node) => {
                searchInputEl = node as HTMLInputElement;
              },
            }),
            el('span', { className: 'api-count font-mono', 'data-testid': 'api-module-count' }, countText, scope),
          ]),
        ]),
        el('div', {
          className: 'modules-grid',
          'data-testid': 'api-modules-grid',
          ref: (node) => {
            modulesGridEl = node;
          },
        }),
      ]),
    ],
    scope
  );

  // Section 3: Engine Architecture & Commands
  const architectureSection = el(
    'section',
    { id: 'architecture', className: 'section section-bordered' },
    [
      el('div', { className: 'container' }, [
        el('div', { className: 'section-header' }, [
          el('h2', { className: 'section-title' }, 'Engine Architecture'),
          el(
            'p',
            { className: 'section-lead' },
            'All visual editors, block compilers, and game-maker layers have been removed. Only the four foundational engine layers remain.'
          ),
        ]),
        el(
          'div',
          { className: 'arch-grid' },
          ARCHITECTURE_LAYERS.map((layer) =>
            el('div', { className: 'arch-card' }, [
              el('h3', { className: 'arch-title' }, `${layer.number}. ${layer.title}`),
              el('p', { className: 'arch-summary' }, layer.summary),
              el('div', { className: 'arch-path font-mono' }, layer.highlights),
            ])
          )
        ),
        el('div', { className: 'cli-panel' }, [
          el('div', { className: 'cli-info' }, [
            el('h3', { className: 'cli-title' }, 'Local Development & Verification'),
            el(
              'p',
              { className: 'cli-desc' },
              'Run the dev server, production build, TypeScript typecheck, or core engine unit tests directly from the repository root.'
            ),
          ]),
          buildCodeBlock(
            `npm run dev    # Start local server on port 3000\nnpm run build  # Build static production bundle\nnpm run lint   # Run TypeScript typecheck\nnpm test       # Execute all engine unit tests`,
            'terminal',
            'Copy development commands',
            scope
          ),
        ]),
      ]),
    ],
    scope
  );

  const footer = el(
    'footer',
    { className: 'site-footer' },
    [
      el('div', { className: 'container footer-inner' }, [
        el('span', { className: 'footer-brand' }, 'VOXL Engine'),
        el('div', { className: 'footer-links' }, [
          el('a', { href: '#quick-start', className: 'footer-link' }, 'Quick Start'),
          el('a', { href: '#live-preview', className: 'footer-link' }, 'Live Preview'),
          el('a', { href: '#api-reference', className: 'footer-link' }, 'API Reference'),
          el('a', { href: '#architecture', className: 'footer-link' }, 'Architecture'),
        ]),
        el('span', { className: 'footer-note' }, 'Zero-dependency TypeScript WebGL2 & WebGPU engine'),
      ]),
    ],
    scope
  );

  const page = el(
    'div',
    { className: 'page-shell' },
    [topBar, el('main', { className: 'page-main' }, [heroSection, quickStartSection, apiSection, architectureSection]), footer],
    scope
  );

  root.appendChild(page);

  // Sync filtered module cards reactively
  scope.subscribe(
    filteredModules,
    (modules) => {
      renderModuleCards(modules);
    },
    true
  );

  // Mount live VOXL WebGL2 canvas
  if (previewMountEl) {
    previewController = mountVoxlLivePreview(previewMountEl, (stats) => {
      meshReadout.value = `${stats.drawCalls} draw call · ${stats.voxels.toLocaleString()} voxels · ${stats.vertices.toLocaleString()} vertices`;
    });
  }

  return () => {
    playgroundController?.dispose();
    playgroundController = null;
    previewController?.dispose();
    moduleCardsScope?.dispose();
    scope.dispose();
  };
}
