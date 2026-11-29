import { BUILD_DATE } from './buildinfo.js';
document.querySelector('#ver').textContent = `${(chrome.runtime.getManifest().version_name || chrome.runtime.getManifest().version)} (${BUILD_DATE})`;

chrome.storage.local.set({ seenVersion: chrome.runtime.getManifest().version_name || chrome.runtime.getManifest().version });
