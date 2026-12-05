import type { MenuItemConstructorOptions } from 'electron';

export const SERVER_MENU_ID = 'lodynest-server-menu';

export function isApplicationMenuTemplate(template: readonly MenuItemConstructorOptions[]): boolean {
  if (template.length < 4) return false;
  return template.some((item) => item.role === 'help' && Array.isArray(item.submenu));
}

/**
 * Pure helper that injects the LodyNest `Server` submenu into upstream Lody's
 * native application menu template (App menu on macOS, File menu on Win/Linux)
 * without duplicating upstream menu definitions or touching context menus.
 */
export function injectServerSubmenuIntoTemplate(
  template: readonly MenuItemConstructorOptions[],
  serverItems: MenuItemConstructorOptions[],
  platform: NodeJS.Platform = process.platform,
  serverMenuLabel = 'Server'
): MenuItemConstructorOptions[] {
  if (serverItems.length === 0) {
    return template.map((item) => ({ ...item }));
  }

  const serverMenuEntry: MenuItemConstructorOptions = {
    id: SERVER_MENU_ID,
    label: serverMenuLabel,
    submenu: serverItems,
  };

  const cloned = template.map((item) => ({
    ...item,
    ...(Array.isArray(item.submenu)
      ? { submenu: item.submenu.map((sub) => ({ ...sub })) }
      : {}),
  }));

  const targetMenu = cloned[0];
  if (!targetMenu || !Array.isArray(targetMenu.submenu)) {
    return cloned;
  }

  const filteredSubmenu = targetMenu.submenu.filter((sub) => sub.id !== SERVER_MENU_ID);
  const quitIdx = filteredSubmenu.findIndex((sub) => sub.role === 'quit');
  const servicesIdx = filteredSubmenu.findIndex((sub) => sub.role === 'services');
  const insertIdx =
    platform === 'darwin' && servicesIdx > 0
      ? servicesIdx - 1
      : quitIdx > 0
        ? quitIdx - 1
        : filteredSubmenu.length;

  filteredSubmenu.splice(insertIdx, 0, { type: 'separator' }, serverMenuEntry);
  targetMenu.submenu = filteredSubmenu;
  return cloned;
}
