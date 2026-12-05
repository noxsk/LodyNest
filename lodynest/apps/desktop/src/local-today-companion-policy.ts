/**
 * Pure, dependency-free build-time fusion helper for upstream
 * `packages/components/src/components/today/today-companion.tsx`.
 *
 * Patches TodayCompanion without editing any upstream file so packaged
 * production builds mirror entry `<link rel="stylesheet">` tags relocated into
 * `<body>` by `bootShellPlugin()`, mirror CSSOM-inserted plugin theme styles,
 * and await stylesheet load before revealing the native Today window.
 */

const SHOW_ANCHOR = `  const ready = useRef(false);
  const document = popup.document;
  const show = useCallback(() => {
    if (ready.current) return;
    ready.current = true;
    void getIpcServices()?.app.updateTodayCompanion(name, { type: 'show' }).catch(console.error);
  }, [name]);`;

const SHOW_REPLACEMENT = `  const ready = useRef(false);
  const stylesReadyRef = useRef<Promise<void>>(Promise.resolve());
  const document = popup.document;
  const show = useCallback(() => {
    if (ready.current) return;
    ready.current = true;
    void stylesReadyRef.current
      .then(() => getIpcServices()?.app.updateTodayCompanion(name, { type: 'show' }))
      .catch(console.error);
  }, [name]);`;

const MIRROR_EFFECT_ANCHOR = `  useLayoutEffect(() => {
    const source = window.document;
    const mirrorAppearance = () => {
      const root = source.documentElement;
      document.documentElement.className = root.className;
      document.documentElement.style.cssText = root.style.cssText;
      document.documentElement.lang = root.lang;
      document.documentElement.dir = root.dir;
    };
    const sheets = new Map<Element, Element>();
    const mirrorStyles = () => {
      const styles = new Set(source.head.querySelectorAll('link[rel="stylesheet"], style'));
      for (const [original, copy] of sheets) {
        if (!styles.has(original)) {
          copy.remove();
          sheets.delete(original);
        }
      }
      for (const original of styles) {
        const copy = sheets.get(original);
        if (copy) {
          if (original.tagName === 'STYLE') copy.textContent = original.textContent;
          continue;
        }
        const imported = document.importNode(original, true);
        if (imported.tagName === 'LINK') {
          imported.setAttribute('href', (original as HTMLLinkElement).href);
        }
        sheets.set(original, imported);
        document.head.append(imported);
      }
    };
    mirrorAppearance();
    mirrorStyles();
    const observer = new MutationObserver(mirrorAppearance);
    observer.observe(source.documentElement, { attributes: true });
    const styleObserver = new MutationObserver(mirrorStyles);
    styleObserver.observe(source.head, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      styleObserver.disconnect();
    };
  }, [document]);`;

const MIRROR_EFFECT_REPLACEMENT = `  useLayoutEffect(() => {
    const mirrored = mirrorTodayCompanionDocumentStyles(window.document, document);
    stylesReadyRef.current = mirrored.waitUntilReady();
    return () => {
      mirrored.dispose();
    };
  }, [document]);`;

export function transformUpstreamTodayCompanion(
  code: string,
  stylesHelperImportPath: string
): string {
  if (code.includes('mirrorTodayCompanionDocumentStyles')) {
    return code;
  }

  const normalizedCode = code.replaceAll('\r\n', '\n');

  if (!normalizedCode.includes(SHOW_ANCHOR)) {
    throw new Error(
      '[lodynest] Upstream today-companion.tsx no longer matches the show() anchor; inspect whether upstream fixed body stylesheet mirroring and update local-today-companion-policy.ts.'
    );
  }
  if (!normalizedCode.includes(MIRROR_EFFECT_ANCHOR)) {
    throw new Error(
      '[lodynest] Upstream today-companion.tsx no longer matches the style mirroring effect anchor; inspect whether upstream fixed body stylesheet mirroring and update local-today-companion-policy.ts.'
    );
  }

  const normalizedImport = stylesHelperImportPath.replaceAll('\\', '/');
  const importLine = `import { mirrorTodayCompanionDocumentStyles } from ${JSON.stringify(normalizedImport)};\n`;

  return (
    importLine +
    normalizedCode
      .replace(SHOW_ANCHOR, SHOW_REPLACEMENT)
      .replace(MIRROR_EFFECT_ANCHOR, MIRROR_EFFECT_REPLACEMENT)
  );
}
