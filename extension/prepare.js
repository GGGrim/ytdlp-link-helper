// Runs in every frame before the page loads. The browser records only 250
// resources per frame by default. Video segments fill that up quickly, and
// playlists loaded later would be missing when the popup searches again.
performance.setResourceTimingBufferSize(5000);
globalThis.linkHelperReady = true; // see popup.js
