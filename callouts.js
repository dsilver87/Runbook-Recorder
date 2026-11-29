// Step callouts, matching Confluence's panel types (Info / Note / Success / Warning / Error), shared by every exporter.
export const CALLOUTS = {
  info: { label: 'Info', color: '#0747a6', accent: '#0065ff', bg: '#deebff', rgb: [0.027, 0.278, 0.651], bgRgb: [0.871, 0.922, 1.0] },
  note: { label: 'Note', color: '#403294', accent: '#6554c0', bg: '#eae6ff', rgb: [0.251, 0.196, 0.58], bgRgb: [0.918, 0.902, 1.0] },
  success: { label: 'Success', color: '#006644', accent: '#00875a', bg: '#e3fcef', rgb: [0.0, 0.4, 0.267], bgRgb: [0.89, 0.988, 0.937] },
  warning: { label: 'Warning', color: '#974f0c', accent: '#ff991f', bg: '#fffae6', rgb: [0.592, 0.31, 0.047], bgRgb: [1.0, 0.98, 0.902] },
  error: { label: 'Error', color: '#bf2600', accent: '#de350b', bg: '#ffebe6', rgb: [0.749, 0.149, 0.0], bgRgb: [1.0, 0.922, 0.902] },
};
// Older guides used 'tip' for the green box; it is now 'success'.
export const calloutKey = (t) => (t === 'tip' ? 'success' : t);
export const calloutOf = (s) => {
  const k = s && calloutKey(s.calloutType);
  return k && CALLOUTS[k] && String(s.calloutText || '').trim() ? { type: k, ...CALLOUTS[k], text: String(s.calloutText).trim() } : null;
};
