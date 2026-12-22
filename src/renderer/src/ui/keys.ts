/** Shortcut labels: the code takes Ctrl or ⌘ everywhere, but on a Mac the labels should say ⌘ (Ctrl+click is right-click there). */
export const isMac = window.api.platform === 'darwin'
export const MOD = isMac ? '⌘' : 'Ctrl'
export const keys = (s: string) => (isMac ? s.replace(/\bCtrl\b/g, '⌘').replace(/\bAlt\b/g, '⌥') : s)
