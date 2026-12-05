/**
 * Runtime style mirroring helper for upstream Lody's shared-renderer Today
 * companion window (`packages/components/src/components/today/today-companion.tsx`).
 *
 * Why this exists:
 * Upstream's `bootShellPlugin()` (`packages/components/vite-boot-shell.ts`,
 * `moveStylesheetsAfterBootShell`) relocates the entry `<link rel="stylesheet">`
 * out of `<head>` to the end of `<body>` during production builds (`apply: 'build'`).
 * Upstream's `TodayCompanion` only queried and observed `source.head`, so packaged
 * Local Mode builds opened an unstyled Today floating window (missing all StyleX
 * and product CSS). In addition, plugin extension themes (e.g. Aqua) inject rules
 * via `sheet.insertRule(...)` leaving `style.textContent` empty.
 */

export interface MirroredCompanionStyles {
  waitUntilReady: () => Promise<void>;
  dispose: () => void;
}

const DEFAULT_STYLESHEET_READY_TIMEOUT_MS = 400;

export function collectSourceDocumentStyles(source: Document): Element[] {
  const result: Element[] = [];
  const seen = new Set<Element>();
  const append = (list: Iterable<Element> | ArrayLike<Element> | null | undefined) => {
    if (!list) return;
    for (const el of Array.from(list)) {
      if (!seen.has(el)) {
        seen.add(el);
        result.push(el);
      }
    }
  };

  if (source.head) {
    append(source.head.querySelectorAll('link[rel="stylesheet"], style'));
  }
  if (source.body) {
    // Only direct children of <body>: captures Vite entry `<link rel="stylesheet">`
    // relocated by `moveStylesheetsAfterBootShell`, without scraping nested inline
    // `<style>` tags inside component subtrees (e.g. SVG / DocumentStyle).
    append(source.body.querySelectorAll(':scope > link[rel="stylesheet"]'));
  }
  return result;
}

export function readStyleElementCss(styleEl: Element): string {
  const text = styleEl.textContent ?? '';
  if (text.trim().length > 0) {
    return text;
  }
  try {
    const sheet = (styleEl as HTMLStyleElement).sheet;
    if (sheet && sheet.cssRules && sheet.cssRules.length > 0) {
      return Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n');
    }
  } catch {
    // Ignore cross-origin or detached sheet access errors
  }
  return text;
}

export function mirrorTodayCompanionDocumentStyles(
  source: Document,
  target: Document,
  options?: { readyTimeoutMs?: number }
): MirroredCompanionStyles {
  const readyTimeoutMs = options?.readyTimeoutMs ?? DEFAULT_STYLESHEET_READY_TIMEOUT_MS;

  const mirrorAppearance = () => {
    const root = source.documentElement;
    const targetRoot = target.documentElement;
    targetRoot.className = root.className;
    targetRoot.style.cssText = root.style.cssText;
    targetRoot.lang = root.lang;
    targetRoot.dir = root.dir;
    const dataTheme = root.getAttribute('data-theme');
    if (dataTheme !== null) {
      targetRoot.setAttribute('data-theme', dataTheme);
    } else {
      targetRoot.removeAttribute('data-theme');
    }
  };

  const sheets = new Map<Element, Element>();
  const pendingLinkLoads: Promise<void>[] = [];

  const trackLinkLoad = (linkEl: HTMLLinkElement) => {
    if (linkEl.sheet) return;
    const p = new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, readyTimeoutMs);
      linkEl.addEventListener('load', done, { once: true });
      linkEl.addEventListener('error', done, { once: true });
    });
    pendingLinkLoads.push(p);
  };

  const mirrorStyles = () => {
    const styles = new Set(collectSourceDocumentStyles(source));
    for (const [original, copy] of sheets) {
      if (!styles.has(original)) {
        copy.remove();
        sheets.delete(original);
      }
    }
    for (const original of styles) {
      const existingCopy = sheets.get(original);
      if (existingCopy) {
        if (original.tagName === 'STYLE') {
          const nextCss = readStyleElementCss(original);
          if (existingCopy.textContent !== nextCss) {
            existingCopy.textContent = nextCss;
          }
        }
        continue;
      }
      const imported = target.importNode(original, true);
      if (imported.tagName === 'LINK') {
        const href = (original as HTMLLinkElement).href;
        if (href) {
          imported.setAttribute('href', href);
        }
        trackLinkLoad(imported as HTMLLinkElement);
      } else if (imported.tagName === 'STYLE') {
        const css = readStyleElementCss(original);
        if (css && imported.textContent !== css) {
          imported.textContent = css;
        }
      }
      sheets.set(original, imported);
      target.head.append(imported);
    }
  };

  mirrorAppearance();
  mirrorStyles();

  const MutationObs =
    source.defaultView?.MutationObserver ??
    (typeof MutationObserver === 'function' ? MutationObserver : null);

  let appearanceObserver: MutationObserver | null = null;
  let styleObserver: MutationObserver | null = null;

  if (MutationObs) {
    appearanceObserver = new MutationObs(mirrorAppearance);
    appearanceObserver.observe(source.documentElement, { attributes: true });
    styleObserver = new MutationObs(mirrorStyles);
    if (source.head) {
      styleObserver.observe(source.head, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
    if (source.body) {
      styleObserver.observe(source.body, { childList: true });
    }
  }

  return {
    waitUntilReady: () =>
      pendingLinkLoads.length > 0 ? Promise.all(pendingLinkLoads).then(() => undefined) : Promise.resolve(),
    dispose: () => {
      appearanceObserver?.disconnect();
      styleObserver?.disconnect();
    },
  };
}
