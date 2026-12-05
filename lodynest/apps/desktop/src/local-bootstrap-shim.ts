/**
 * Zero-upstream-edit wrapper around `Lody/apps/electron/src/main/desktop-bootstrap.ts`.
 *
 * Preserves all upstream Local Mode bootstrap behavior (daily desktop log, Linux keyring
 * fallback, hang diagnostics, `lody-file:` scheme) while keeping the `LodyNest` product
 * name instead of letting upstream overwrite it to `Lody OSS`.
 */
import '@lody-electron-upstream/main/desktop-bootstrap';
import { app } from 'electron';

app.setName('LodyNest');
