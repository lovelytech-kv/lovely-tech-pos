/**
 * Unsaved-changes flag for the Backup Settings card.
 *
 * SettingsPanel is mounted inside a tab; POSHome's navigate() consults this
 * flag before switching tabs so a shop owner cannot silently lose a schedule
 * change. The flag is module-level because the component unmounts on tab
 * change and a React state value would disappear with it.
 */
let backupSettingsDirty = false;

export function setBackupSettingsDirty(dirty: boolean): void {
  backupSettingsDirty = dirty;
}

export function isBackupSettingsDirty(): boolean {
  return backupSettingsDirty;
}
