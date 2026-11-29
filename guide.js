import { BUILD_DATE } from './buildinfo.js';
const v = (chrome.runtime.getManifest().version_name || chrome.runtime.getManifest().version);
document.querySelector('#ver').textContent = `Version ${v} · ${BUILD_DATE}`;
