/**
 * Zero-upstream-edit wrapper around `Lody/apps/electron/src/main/menu.ts`.
 *
 * Preserves the full localized upstream Lody application menu (File, Edit, View,
 * Window, Help) in Local Mode while natively injecting the localized `Server`
 * submenu (`Local Mode (No Server)`, saved LodyNest servers, `Connect a Server…`,
 * and `Manage Servers in Settings…`).
 */
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';
import * as upstreamMenu from '@lody-electron-upstream/main/menu';
import { getDesktopRuntimeHooks } from './desktop-hooks.ts';
import {
  getDesktopMenuCopy,
  normalizeDesktopLocale,
  resolveDesktopLocale,
  type DesktopLocale,
} from './desktop-i18n.ts';
import {
  injectServerSubmenuIntoTemplate,
  isApplicationMenuTemplate,
} from './menu-injection.ts';

let lastAppMenuTemplate: MenuItemConstructorOptions[] | null = null;
let lastMenuOptions: Parameters<typeof upstreamMenu.setupApplicationMenu>[0] | null = null;
let activeMenuLocale: DesktopLocale = 'en';
let augmentorInstalled = false;

function resolveInitialMenuLocale(): DesktopLocale {
  try {
    return resolveDesktopLocale(app.getPreferredSystemLanguages());
  } catch {
    return 'en';
  }
}

function installMenuAugmentor(): void {
  if (augmentorInstalled) return;
  augmentorInstalled = true;

  const originalBuildFromTemplate = Menu.buildFromTemplate.bind(Menu);
  Menu.buildFromTemplate = (template: MenuItemConstructorOptions[]) => {
    if (isApplicationMenuTemplate(template)) {
      lastAppMenuTemplate = template;
      const hooks = getDesktopRuntimeHooks();
      const serverItems = hooks?.buildServerMenuItems(activeMenuLocale) ?? [];
      const copy = getDesktopMenuCopy(activeMenuLocale);
      const augmented = injectServerSubmenuIntoTemplate(
        template,
        serverItems,
        process.platform,
        copy.serverMenuLabel
      );
      return originalBuildFromTemplate(augmented);
    }
    return originalBuildFromTemplate(template);
  };

  const hooks = getDesktopRuntimeHooks();
  hooks?.registerMenuRefresher(() => {
    if (!lastAppMenuTemplate) return;
    const serverItems = hooks.buildServerMenuItems(activeMenuLocale);
    const copy = getDesktopMenuCopy(activeMenuLocale);
    const augmented = injectServerSubmenuIntoTemplate(
      lastAppMenuTemplate,
      serverItems,
      process.platform,
      copy.serverMenuLabel
    );
    Menu.setApplicationMenu(originalBuildFromTemplate(augmented));
  });
  hooks?.registerOpenAboutSettings((tab = 'server') => {
    let win = BrowserWindow.getFocusedWindow() ?? lastMenuOptions?.getMainWindow() ?? null;
    if (!win || win.isDestroyed()) {
      win = lastMenuOptions?.openOrFocusMainWindow() ?? null;
    }
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    const tabId = tab === 'mesh' ? 'lodynest-mesh' : 'lodynest-server';
    const eventName = tab === 'mesh' ? 'lodynest:open-mesh-settings' : 'lodynest:open-server-settings';
    const triggerSettings = () => {
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
      void win.webContents
        .executeJavaScript(
          `(() => {
            window.__LODYNEST_PENDING_SETTINGS_TAB__ = ${JSON.stringify(tabId)};
            const ev = new CustomEvent(${JSON.stringify(eventName)}, { cancelable: true });
            window.dispatchEvent(ev);
            return ev.defaultPrevented;
          })()`
        )
        .then((handled) => {
          if (!handled && win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
            win.webContents.send('app.menuAction', 'settings');
          }
        })
        .catch(() => {
          if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
            win.webContents.send('app.menuAction', 'settings');
          }
        });
    };
    if (win.webContents.isLoading()) {
      win.webContents.once('did-finish-load', triggerSettings);
      return;
    }
    triggerSettings();
  });
}

export function setupApplicationMenu(
  options: Parameters<typeof upstreamMenu.setupApplicationMenu>[0]
): void {
  lastMenuOptions = options;
  activeMenuLocale = resolveInitialMenuLocale();
  app.setName('LodyNest');
  installMenuAugmentor();
  upstreamMenu.setupApplicationMenu(options);
  if (activeMenuLocale !== 'en') {
    upstreamMenu.setMenuLanguage(activeMenuLocale);
  }
}

export function setMenuLanguage(locale: string): void {
  activeMenuLocale = normalizeDesktopLocale(locale) ?? 'en';
  upstreamMenu.setMenuLanguage(locale);
}

export const translateMenu = upstreamMenu.translateMenu;
export const translateAppText = upstreamMenu.translateAppText;
