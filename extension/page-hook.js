(() => {
  if (window.__agyDoubaoPageHookLoaded) return;
  window.__agyDoubaoPageHookLoaded = true;

  const VIDEO_URL_RE =
    /^https?:\/\/[^\s"'<>]+(?:\.mp4|mime_type=video|vlabvod|douyinvod|volccdn|bytevcloud|tos-cn-v-|video_id=|play_addr|download)/i;
  const EXCLUDE_URL_RE =
    /\.(?:png|jpe?g|webp|gif|image|js|mjs|cjs|css|json|woff2?|svg)(?:\?|$)|~tplv-noop\.image|douyinpic\.com|\/static\/js\//i;

  function rankKey(k, url = '') {
    if (/removeAiWatermark|unwatermarked/i.test(k) || /lr=unwatermarked/i.test(url)) return -1;
    if (/download/i.test(k)) return 0;
    if (/main_url|play_url|video_url/i.test(k)) return 1;
    if (/play_addr|url|src/i.test(k)) return 2;
    if (/perf:/i.test(k)) return 3;
    return 4;
  }

  function scanReactVideos() {
    const urls = [];
    const seenUrls = new Set();
    const seenObjs = new WeakSet();
    const propKeys = [];
    const seenPropKeys = new Set();
    let visitedNodes = 0;
    const MAX_NODES = 1200;
    const MAX_DEPTH = 10;

    const recordUrl = (key, val) => {
      if (typeof val !== 'string' || !val.startsWith('http')) return;
      if (EXCLUDE_URL_RE.test(val)) return;
      if (!VIDEO_URL_RE.test(val)) return;
      if (seenUrls.has(val)) return;
      seenUrls.add(val);
      urls.push({ key: String(key || ''), url: val });
    };

    const walk = (obj, depth, keyHint) => {
      if (!obj || depth > MAX_DEPTH || visitedNodes >= MAX_NODES || urls.length >= 24) return;
      if (typeof obj === 'string') {
        recordUrl(keyHint, obj);
        return;
      }
      if (typeof obj !== 'object') return;
      if (seenObjs.has(obj)) return;
      seenObjs.add(obj);
      visitedNodes += 1;

      if (Array.isArray(obj)) {
        for (let i = 0; i < Math.min(obj.length, 30); i += 1) {
          walk(obj[i], depth + 1, keyHint);
        }
        return;
      }

      let keys;
      try {
        keys = Object.keys(obj);
      } catch {
        return;
      }

      for (let i = 0; i < Math.min(keys.length, 60); i += 1) {
        const k = keys[i];
        if (k === 'children' || k === 'stateNode' || k === 'return' || k === 'sibling' || k === '_owner') {
          continue;
        }
        let v;
        try {
          v = obj[k];
        } catch {
          continue;
        }
        if (typeof v === 'string') {
          recordUrl(k, v);
        } else if (v && typeof v === 'object') {
          walk(v, depth + 1, k);
        }
      }
    };

    const cardNodes = [
      ...document.querySelectorAll('[class*="block-video" i], [class*="video-player-wrapper" i], [class*="video-player" i]'),
    ];
    // Start from the latest video card and also include a couple ancestors
    const targets = [];
    const seenEl = new Set();
    for (let i = cardNodes.length - 1; i >= 0 && targets.length < 16; i -= 1) {
      let cur = cardNodes[i];
      for (let up = 0; up < 3 && cur && cur !== document.body; up += 1) {
        if (!seenEl.has(cur)) {
          seenEl.add(cur);
          targets.push(cur);
        }
        cur = cur.parentElement;
      }
    }

    for (const el of targets) {
      if (visitedNodes >= MAX_NODES || urls.length >= 24) break;
      let keys;
      try {
        keys = Object.keys(el);
      } catch {
        continue;
      }
      const reactKeys = keys.filter((k) => k.startsWith('__reactProps$') || k.startsWith('__reactFiber$'));
      for (const rk of reactKeys) {
        const root = el[rk];
        if (!root || typeof root !== 'object') continue;
        // Collect top-level prop key names for diagnostics
        if (propKeys.length < 40) {
          const sample = root.memoizedProps || root.pendingProps || root;
          if (sample && typeof sample === 'object') {
            try {
              for (const sk of Object.keys(sample).slice(0, 20)) {
                if (!seenPropKeys.has(sk) && propKeys.length < 40) {
                  seenPropKeys.add(sk);
                  propKeys.push(sk);
                }
              }
            } catch {
              // ignore
            }
          }
        }
        if (rk.startsWith('__reactFiber$')) {
          let fiber = root;
          for (let step = 0; step < 5 && fiber && visitedNodes < MAX_NODES; step += 1) {
            if (fiber.memoizedProps) walk(fiber.memoizedProps, 0, 'memoizedProps');
            if (fiber.pendingProps) walk(fiber.pendingProps, 0, 'pendingProps');
            if (fiber.memoizedState) walk(fiber.memoizedState, 0, 'memoizedState');
            fiber = fiber.return;
          }
        } else {
          walk(root, 0, rk);
        }
      }
    }

    // Supplement with performance resource entries
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (let i = entries.length - 1; i >= 0 && urls.length < 24; i -= 1) {
        const name = entries[i]?.name || '';
        if (name) recordUrl('perf:resource', name);
      }
    } catch {
      // ignore
    }

    urls.sort((a, b) => rankKey(a.key, a.url) - rankKey(b.key, b.url));
    return { urls, propKeys };
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.type !== '__AGY_DOUBAO_SCAN_REACT_VIDEOS__') return;
    const res = scanReactVideos();
    window.postMessage(
      {
        type: '__AGY_DOUBAO_REACT_VIDEOS_RESULT__',
        reqId: data.reqId,
        urls: res.urls,
        propKeys: res.propKeys,
      },
      '*',
    );
  });
})();
