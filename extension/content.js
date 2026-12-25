(() => {
  if (window.__doubaoVideoOffloadLoaded) return;
  window.__doubaoVideoOffloadLoaded = true;

  const sleep = (ms) => {
    if (document.visibilityState === 'hidden' && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      return chrome.runtime
        .sendMessage({ type: 'SW_SLEEP', ms })
        .catch(() => new Promise((r) => setTimeout(r, ms)));
    }
    return new Promise((r) => setTimeout(r, ms));
  };

  function normText(s) {
    return String(s || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeModelName(raw) {
    return normText(raw)
      .replace(/^模型\s*/i, '')
      .replace(/[>›»∨⌄✓✔×]/g, ' ')
      .replace(/\b(升级|新|免费|限时免费|new|pro|vip)\b/gi, ' ')
      .replace(/(升级|限时免费|免费|新)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('#agy-doubao-island')) return false;
    const rect = el.getBoundingClientRect();
    if (el.offsetParent !== null && rect.width > 0 && rect.height > 0) return true;
    if (window.innerWidth === 0 || window.innerHeight === 0) {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const st = window.getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden') return false;
        cur = cur.parentElement;
      }
      return true;
    }
    return false;
  }

  function queryAllDeep(selector, root = document) {
    const out = [];
    const seen = new Set();
    const stack = [root];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur || !cur.querySelectorAll) continue;
      let matches = [];
      try {
        matches = cur.querySelectorAll(selector);
      } catch {
        matches = [];
      }
      for (const el of matches) {
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
      const all = cur.querySelectorAll('*');
      for (let i = all.length - 1; i >= 0; i -= 1) {
        if (all[i].shadowRoot) stack.push(all[i].shadowRoot);
      }
    }
    return out;
  }

  function findClickable(el) {
    if (!el) return null;
    return el.closest('button, [role="button"], [role="option"], [role="menuitem"], [role="tab"], a, li') || el;
  }

  function isInSidebar(el) {
    if (!el) return false;
    if (el.closest('nav, aside, [class*="sidebar" i], [class*="conversation-list" i], [data-testid*="conversation" i]')) {
      return true;
    }
    if (window.innerWidth >= 800) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.right <= 260 && rect.left < 220) {
        return true;
      }
    }
    return false;
  }

  function getComposerRoot() {
    const input = findPromptInput();
    if (!input) return null;
    const maxH = Math.max(window.innerHeight * 0.55, 420);
    let best = input.parentElement;
    let cur = input.parentElement;
    for (let i = 0; i < 8 && cur && cur !== document.body; i += 1) {
      const rect = cur.getBoundingClientRect();
      if (rect.height > maxH) break;
      const hasButtons = cur.querySelectorAll('button, [role="button"]').length >= 2;
      if (hasButtons) best = cur;
      cur = cur.parentElement;
    }
    return best || input.parentElement;
  }

  function isInComposer(el) {
    if (!el) return false;
    const composer = getComposerRoot();
    return Boolean(composer && composer.contains(el));
  }

  function assertNotBlocked() {
    const captchaEl = queryAllDeep(
      'iframe[src*="captcha"], iframe[src*="secsdk"], [id*="captcha" i], [class*="captcha" i], .secsdk-captcha-drag-wrapper',
    ).find(isVisible);
    if (captchaEl) {
      throw new Error('豆包页面检测到安全验证/滑块，请在该浏览器标签页中手动完成验证后重试。');
    }

    const dialogs = queryAllDeep('[role="dialog"], .semi-modal-content, [class*="login-modal" i]').filter(isVisible);
    for (const dlg of dialogs) {
      const txt = normText(dlg.innerText || '');
      if (/安全验证|滑块验证|拖动滑块|人机验证|行为验证/.test(txt)) {
        throw new Error('豆包页面弹出安全验证，请手动完成后重试。');
      }
      if (/扫码登录|手机号登录|密码登录|请先登录|登录豆包/.test(txt)) {
        throw new Error('豆包尚未登录，请在该浏览器标签页中手动登录后重试。');
      }
    }
  }

  // ============================================================================
  // Composer & Video Generation Mode Helpers
  // ============================================================================
  function findPromptInput() {
    const selectors = [
      'textarea[data-testid*="chat_input" i]',
      'textarea[placeholder*="发消息" i]',
      'textarea[placeholder*="描述" i]',
      'textarea[placeholder*="视频" i]',
      'textarea',
      '[contenteditable="true"][role="textbox"]',
      '[contenteditable="true"]',
    ];
    for (const sel of selectors) {
      const el = queryAllDeep(sel).find((node) => {
        if (!isVisible(node)) return false;
        if (node.closest('[role="dialog"]')) return false;
        return true;
      });
      if (el) return el;
    }
    return null;
  }

  async function waitForPromptInput(timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const el = findPromptInput();
      if (el) return el;
      await sleep(300);
    }
    return null;
  }

  const MODEL_CAPSULE_RE = /^Seedance\s*\d+(?:\.\d+)?(?:\s+(?:Mini|Fast|Flash|Pro|Lite|Max))?$/i;

  function findModelTriggerButton() {
    const scope = getComposerRoot();
    if (!scope) return null;
    const candidates = queryAllDeep('button, [role="button"], div[tabindex], span[role="button"]', scope).filter(isVisible);
    const hits = candidates.filter((el) => {
      if (el.closest('[role="dialog"], [role="menu"], [role="listbox"], .semi-popover-content')) return false;
      const cleaned = normText(el.innerText || el.textContent)
        .replace(/^模型\s*/i, '')
        .replace(/[>›»∨⌄]/g, '')
        .trim();
      return cleaned.length > 0 && MODEL_CAPSULE_RE.test(cleaned);
    });
    hits.sort((a, b) => normText(a.innerText).length - normText(b.innerText).length);
    return hits[0] || null;
  }

  function findRatioDurationTriggerButton() {
    const EXCLUDED_TESTIDS = new Set([
      'chat_input_action_model',
      'chat_input_action_mode',
      'workspace-switch-chip',
    ]);
    const candidates = queryAllDeep('button, [role="button"], div[tabindex], span[role="button"]').filter((el) => {
      if (!isVisible(el)) return false;
      const tid = el.getAttribute('data-testid') || '';
      if (EXCLUDED_TESTIDS.has(tid)) return false;
      if (el.closest('[role="dialog"], [role="menu"], [role="listbox"], .semi-popover-content')) return false;
      return true;
    });
    const exactMatch = candidates.find((el) => {
      const t = normText(el.innerText || el.textContent);
      return t.length > 0 && t.length <= 28 && /(\d+:\d+|自动)\s*[·•・|]\s*\d+s/i.test(t);
    });
    if (exactMatch) return exactMatch;

    // Only match bare "自动" or ratio capsule when already in video mode
    if (!isVideoModeActive()) return null;
    const scope = getComposerRoot() || document.body;
    return (
      queryAllDeep('button, [role="button"], div[tabindex]', scope).find((el) => {
        if (!isVisible(el)) return false;
        const tid = el.getAttribute('data-testid') || '';
        if (EXCLUDED_TESTIDS.has(tid)) return false;
        const t = normText(el.innerText || el.textContent).replace(/[>›»∨⌄]/g, '').trim();
        return /^(自动|\d+:\d+)(\s*[·•・|]\s*\d+s?)?$/i.test(t);
      }) || null
    );
  }

  function isVideoModeActive() {
    if (findModelTriggerButton()) return true;
    const pills = queryAllDeep('button, [role="button"], span, div').filter(isVisible);
    return pills.some((el) => {
      const t = normText(el.innerText || el.textContent);
      return /^视频生成\s*[×✕x]?$/.test(t) && (el.querySelector('svg') || el.className?.toString().includes('active'));
    });
  }

  function getActiveModelText() {
    const btn = findModelTriggerButton();
    if (!btn) return null;
    const cleaned = normalizeModelName(btn.innerText || btn.textContent);
    return cleaned || null;
  }

  function getActiveRatioDurationText() {
    const btn = findRatioDurationTriggerButton();
    if (!btn) return null;
    return normText(btn.innerText || btn.textContent).replace(/[>›»]/g, '').trim() || null;
  }

  async function ensureVideoGenerationMode() {
    if (isVideoModeActive()) {
      return { ok: true, alreadyActive: true };
    }

    const findVideoEntry = () => {
      // Exact Doubao skill bar button for "视频生成"
      const directSkillBtn = queryAllDeep('button[data-testid="skill_bar_button_17"]').find(isVisible);
      if (directSkillBtn) return directSkillBtn;

      const candidates = queryAllDeep('button, [role="button"], [role="menuitem"], [role="option"], a, div, span')
        .filter((el) => {
          if (!isVisible(el)) return false;
          if (isInSidebar(el)) return false;
          const t = normText(el.innerText || el.textContent);
          return t === '视频生成' || t === '生成视频' || t === 'AI 视频' || t === 'AI视频';
        });
      // Prefer elements inside/near the composer, then deepest leaf nodes
      candidates.sort((a, b) => {
        const compDiff = (isInComposer(b) ? 1 : 0) - (isInComposer(a) ? 1 : 0);
        if (compDiff !== 0) return compDiff;
        return (a.children?.length || 0) - (b.children?.length || 0);
      });
      return candidates[0] || null;
    };

    const waitForVideoEntry = async (timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (isVideoModeActive()) return null;
        const found = findVideoEntry();
        if (found) return found;
        await sleep(250);
      }
      return null;
    };

    let entry = await waitForVideoEntry(5000);
    if (isVideoModeActive()) {
      return { ok: true, alreadyActive: true };
    }

    // If Doubao opened in "云电脑" / "豆包工作" mode, switch back to standard "对话" / "豆包" mode
    if (!entry) {
      const modeBtn = queryAllDeep('button[data-testid="chat_input_action_mode"]').find(isVisible);
      if (modeBtn && /云电脑/.test(normText(modeBtn.innerText))) {
        modeBtn.click();
        await sleep(300);
        const dialogOpt = queryAllDeep('[role="menuitem"], [role="option"], .semi-dropdown-item, button, div, span').find(
          (el) => isVisible(el) && !el.isEqualNode(modeBtn) && normText(el.innerText) === '对话',
        );
        if (dialogOpt) {
          findClickable(dialogOpt).click();
          await sleep(600);
          entry = await waitForVideoEntry(3500);
        } else {
          await closeOverlays();
        }
      }
    }

    if (!entry) {
      const wsBtn = queryAllDeep('button[data-testid="workspace-switch-chip"]').find(isVisible);
      if (wsBtn && /豆包工作/.test(normText(wsBtn.innerText))) {
        wsBtn.click();
        await sleep(300);
        const stdOpt = queryAllDeep('[role="menuitem"], [role="option"], .semi-dropdown-item, button, div, span').find(
          (el) => isVisible(el) && !el.isEqualNode(wsBtn) && /^豆包$/.test(normText(el.innerText)),
        );
        if (stdOpt) {
          findClickable(stdOpt).click();
          await sleep(800);
          entry = await waitForVideoEntry(4000);
        } else {
          await closeOverlays();
        }
      }
    }

    if (!entry) {
      // Try expanding "技能" / "更多技能" near composer/main area if video generation pill is tucked away
      const moreCandidates = queryAllDeep('button, [role="button"]').filter((el) => {
        if (!isVisible(el)) return false;
        if (isInSidebar(el)) return false;
        const t = normText(el.innerText || el.textContent);
        return /^(技能|更多技能|更多|工具|创作|AI 创作|AI创作)$/.test(t);
      });
      moreCandidates.sort((a, b) => (isInComposer(b) ? 1 : 0) - (isInComposer(a) ? 1 : 0));
      const moreBtn = moreCandidates[0];
      if (moreBtn) {
        moreBtn.click();
        await sleep(350);
        entry = await waitForVideoEntry(2500);
      }
    }

    if (!entry) {
      return { ok: false, reason: 'video_mode_entry_not_found' };
    }

    findClickable(entry).click();
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      await sleep(250);
      if (isVideoModeActive()) {
        return { ok: true, alreadyActive: false };
      }
    }
    return { ok: false, reason: 'video_mode_did_not_activate' };
  }

  // ============================================================================
  // Model / Aspect Ratio / Duration Controls
  // ============================================================================
  async function closeOverlays() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    await sleep(150);
    // Click neutral empty space only if popover is still visible
    const pop = findVisiblePopover(/模型|比例|时长/);
    if (pop) {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 8, clientY: 8 }));
      document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 8, clientY: 8 }));
      document.body.click();
      await sleep(150);
    }
  }

  function dispatchRealClick(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;
    for (const evtName of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      const Ctor = evtName.startsWith('pointer') ? PointerEvent : MouseEvent;
      el.dispatchEvent(
        new Ctor(evtName, {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX,
          clientY,
          button: 0,
          buttons: evtName.endsWith('down') ? 1 : 0,
        }),
      );
    }
  }

  function findVisiblePopover(contentRegex) {
    const selectors = [
      '.semi-popover-content',
      '.semi-portal [role="menu"]',
      '.semi-portal [role="listbox"]',
      '.semi-portal [role="dialog"]',
      '.semi-portal > div',
      '[data-radix-popper-content-wrapper]',
      '[role="listbox"]',
      '[role="menu"]',
      '[role="dialog"]',
    ];
    for (const sel of selectors) {
      const hit = queryAllDeep(sel).find((el) => {
        if (!isVisible(el)) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 100 || rect.width > 640 || rect.height < 60 || rect.height > 720) return false;
        return contentRegex.test(el.innerText || '');
      });
      if (hit) return hit;
    }
    // Fallback: locate a compact visible portal/floating container under body > div
    const candidates = [];
    for (const child of document.body.children) {
      if (child.id === 'agy-doubao-island') continue;
      if (child.contains(findPromptInput())) continue;
      if (!isVisible(child)) continue;
      const nodes = [child, ...queryAllDeep('div', child)];
      for (const el of nodes) {
        if (!isVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 120 || rect.width > 600 || rect.height < 80 || rect.height > 680) continue;
        const txt = el.innerText || '';
        if (contentRegex.test(txt) && txt.length <= 400) {
          candidates.push(el);
        }
      }
    }
    candidates.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
    return candidates[0] || null;
  }

  async function setDoubaoModel(targetModel) {
    const targetNorm = normalizeModelName(targetModel).toLowerCase();
    let trigger = null;
    const triggerDeadline = Date.now() + 5000;
    while (Date.now() < triggerDeadline) {
      trigger = findModelTriggerButton();
      if (trigger) break;
      await sleep(250);
    }
    if (!trigger) return { ok: false, reason: 'model_trigger_not_found' };

    const curNorm = normalizeModelName(trigger.innerText || trigger.textContent).toLowerCase();
    if (curNorm === targetNorm) {
      return { ok: true, alreadySet: true, value: normalizeModelName(trigger.innerText) };
    }

    trigger.click();
    let popover = null;
    const deadline = Date.now() + 3500;
    while (Date.now() < deadline) {
      await sleep(180);
      popover = findVisiblePopover(/Seedance/i);
      if (popover) break;
    }
    if (!popover) return { ok: false, reason: 'model_popover_not_found' };

    const candidates = queryAllDeep(
      '[role="option"], [role="menuitem"], li, button, [role="button"], div',
      popover,
    ).filter((el) => {
      if (!isVisible(el)) return false;
      const t = normText(el.innerText || el.textContent);
      return t.length > 0 && t.length <= 48 && /Seedance/i.test(t);
    });

    // Deduplicate to deepest nodes matching each distinct model name
    const scored = candidates
      .map((el) => {
        const raw = normText(el.innerText || el.textContent);
        const norm = normalizeModelName(raw).toLowerCase();
        const hasUpgrade = /升级/.test(raw);
        return { el, raw, norm, hasUpgrade, children: el.children?.length || 0, len: raw.length };
      })
      .filter((item) => item.norm === targetNorm);

    if (scored.length === 0) {
      const available = [...new Set(candidates.map((el) => normalizeModelName(el.innerText)))].slice(0, 12);
      await closeOverlays();
      return { ok: false, reason: 'model_option_not_found', target: targetModel, available };
    }

    // Prefer the compact option row (not giant container wrapping multiple items)
    scored.sort((a, b) => a.len - b.len || a.children - b.children);
    const chosen = scored[0];
    findClickable(chosen.el).click();
    await sleep(300);
    await closeOverlays();

    return {
      ok: true,
      value: normalizeModelName(chosen.raw),
      requiresUpgrade: chosen.hasUpgrade || undefined,
    };
  }

  function readDurationLabelFromPopover(popover) {
    const labelMatch = (popover.innerText || '').match(/时长\s*(\d{1,2})\s*s/i);
    if (labelMatch) return Number(labelMatch[1]);
    return null;
  }

  function readDurationFromPopover(popover) {
    const labelVal = readDurationLabelFromPopover(popover);
    if (Number.isFinite(labelVal) && labelVal > 0) return labelVal;
    const slider = queryAllDeep('input[type="range"], [role="slider"]', popover).find(isVisible);
    if (slider) {
      const val = Number(slider.value ?? slider.getAttribute('aria-valuenow'));
      if (Number.isFinite(val) && val > 0) return val;
    }
    return null;
  }

  function setNativeRangeValue(rangeInput, desired) {
    const prevValue = rangeInput.value;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(rangeInput, String(desired));
    else rangeInput.value = String(desired);
    const tracker = rangeInput._valueTracker;
    if (tracker && typeof tracker.setValue === 'function') {
      tracker.setValue(prevValue);
    }
    rangeInput.dispatchEvent(new Event('input', { bubbles: true }));
    rangeInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function dispatchTrackClickAtDuration(targetEl, desired, min, max) {
    const span = Math.max(max - min, 1);
    const ratio = Math.min(Math.max((desired - min) / span, 0), 1);
    const rect = targetEl.getBoundingClientRect();
    const clientX = rect.left + rect.width * ratio;
    const clientY = rect.top + rect.height / 2;
    for (const evtName of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      const Ctor = evtName.startsWith('pointer') ? PointerEvent : MouseEvent;
      targetEl.dispatchEvent(
        new Ctor(evtName, {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX,
          clientY,
          button: 0,
          buttons: evtName.endsWith('down') ? 1 : 0,
        }),
      );
    }
  }

  function readDurationFromTriggerButton() {
    const text = getActiveRatioDurationText() || '';
    const m = text.match(/(\d{1,2})\s*s\b/i);
    return m ? Number(m[1]) : null;
  }

  async function fineTuneSliderWithKeys(focusEl, popover, desired) {
    let actual = readDurationFromPopover(popover);
    if (!focusEl || actual === null || actual === desired) return actual;
    focusEl.focus();
    for (let step = 0; step < 15 && actual !== desired; step += 1) {
      const key = actual < desired ? 'ArrowRight' : 'ArrowLeft';
      focusEl.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true }));
      focusEl.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, bubbles: true }));
      await sleep(80);
      const next = readDurationFromPopover(popover);
      if (next === actual) break;
      actual = next;
    }
    return actual;
  }

  async function setDurationInPopover(popover, targetDuration) {
    const desired = Math.min(Math.max(Math.round(Number(targetDuration)), 4), 15);
    const current = readDurationFromPopover(popover);
    if (current === desired) {
      return { ok: true, alreadySet: true, value: `${desired}s` };
    }

    const readVerifiedDuration = () => {
      const triggerVal = readDurationFromTriggerButton();
      const labelVal = readDurationLabelFromPopover(popover);
      const sliderVal = readDurationFromPopover(popover);
      return labelVal ?? triggerVal ?? sliderVal;
    };

    // Strategy 1: Native range input (with React _valueTracker reset + pointer click fallback + verification)
    const rangeInput = queryAllDeep('input[type="range"]', popover).find(isVisible);
    if (rangeInput) {
      const min = Number(rangeInput.min !== '' ? rangeInput.min : 4);
      const max = Number(rangeInput.max !== '' ? rangeInput.max : 15);

      // Attempt 1a: Native value setter with React _valueTracker reset
      setNativeRangeValue(rangeInput, desired);
      await sleep(200);
      let actual = readVerifiedDuration();
      if (actual === desired) {
        return { ok: true, value: `${desired}s`, actual, method: 'range-tracker' };
      }

      // Attempt 1b: Simulated pointer/mouse click at exact coordinate on the range input
      dispatchTrackClickAtDuration(rangeInput, desired, min, max);
      await sleep(200);
      actual = readVerifiedDuration();
      if (actual === desired) {
        return { ok: true, value: `${desired}s`, actual, method: 'range-click' };
      }

      // Attempt 1c: Keyboard arrow fine-tuning
      actual = await fineTuneSliderWithKeys(rangeInput, popover, desired);
      if (actual === desired) {
        return { ok: true, value: `${desired}s`, actual, method: 'range-keys' };
      }
    }

    // Strategy 2: Custom [role="slider"] or widest slider track inside popover
    const slider = queryAllDeep('[role="slider"]', popover).find(isVisible);
    const trackCandidates = [
      ...queryAllDeep('[class*="slider-rail" i], [class*="slider-track" i], [class*="track" i]', popover),
      ...(slider ? [slider.closest('[class*="slider" i]') || slider.parentElement] : []),
      ...queryAllDeep('[class*="slider" i]', popover),
    ].filter((el) => {
      if (!el || !isVisible(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 80 && r.height <= 44;
    });
    trackCandidates.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width);
    const track = trackCandidates[0] || null;

    if (track) {
      const min = Number(slider?.getAttribute('aria-valuemin') ?? rangeInput?.min ?? 4);
      const max = Number(slider?.getAttribute('aria-valuemax') ?? rangeInput?.max ?? 15);
      dispatchTrackClickAtDuration(track, desired, min, max);
      await sleep(220);

      let actual = await fineTuneSliderWithKeys(slider || rangeInput, popover, desired);
      if (actual === desired) {
        return { ok: true, value: `${desired}s`, actual, method: 'track-click' };
      }
      return { ok: false, reason: 'duration_mismatch', desired, actual };
    }

    if (rangeInput) {
      const actual = readVerifiedDuration();
      return { ok: false, reason: 'duration_mismatch', desired, actual };
    }

    return { ok: false, reason: 'duration_slider_not_found' };
  }

  async function setRatioAndDuration(aspectRatio, duration) {
    let trigger = null;
    const triggerDeadline = Date.now() + 5000;
    while (Date.now() < triggerDeadline) {
      trigger = findRatioDurationTriggerButton();
      if (trigger) break;
      await sleep(250);
    }
    if (!trigger) return { ok: false, reason: 'ratio_duration_trigger_not_found' };

    dispatchRealClick(trigger);
    let popover = null;
    const deadline = Date.now() + 3500;
    while (Date.now() < deadline) {
      await sleep(180);
      popover = findVisiblePopover(/比例|时长/);
      if (popover) break;
    }
    if (!popover) return { ok: false, reason: 'ratio_duration_popover_not_found' };

    const details = {};

    if (aspectRatio) {
      const targetRatio = normText(aspectRatio);
      const ratioCandidates = queryAllDeep('button, [role="button"], [role="radio"], [role="option"], span, div', popover)
        .filter((el) => {
          if (!isVisible(el)) return false;
          const t = normText(el.innerText || el.textContent);
          return t === targetRatio;
        })
        .sort((a, b) => (a.children?.length || 0) - (b.children?.length || 0));

      if (ratioCandidates.length > 0) {
        const inner = ratioCandidates[0];
        const card = inner.closest('button, [role="button"], [role="radio"], [role="option"]');
        const target = card && card !== popover && !card.matches('[role="dialog"]') ? card : inner;
        dispatchRealClick(target);
        if (target !== inner) dispatchRealClick(inner);
        await sleep(220);
        details.aspectRatio = { ok: true, value: targetRatio };
      } else {
        details.aspectRatio = { ok: false, reason: 'ratio_option_not_found', target: targetRatio };
      }
    }

    if (duration != null) {
      details.duration = await setDurationInPopover(popover, duration);
    }

    await closeOverlays();
    await sleep(150);
    const afterText = getActiveRatioDurationText();
    if (duration != null && afterText) {
      const m = afterText.match(/(\d{1,2})\s*s\b/i);
      const desired = Math.min(Math.max(Math.round(Number(duration)), 4), 15);
      if (m && Number(m[1]) !== desired) {
        details.duration = {
          ...(details.duration || {}),
          ok: false,
          reason: 'duration_not_applied_on_trigger',
          desired,
          actual: Number(m[1]),
        };
      }
    }
    const ok =
      (!details.aspectRatio || details.aspectRatio.ok) && (!details.duration || details.duration.ok);
    return { ok, afterText, ...details };
  }

  // ============================================================================
  // Reference / First-Last Frame Image Upload
  // ============================================================================
  function base64ToFile(base64, name, mimeType) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], name || 'frame.png', { type: mimeType || 'image/png' });
  }

  function getMainAreaPreviewImgs() {
    const imgs = queryAllDeep('img').filter((img) => {
      if (!isVisible(img)) return false;
      if (isInSidebar(img)) return false;
      if (img.closest('[data-testid*="receive_message" i], [class*="receive-message" i], [class*="avatar" i], header, nav')) {
        return false;
      }
      const src = img.currentSrc || img.src || '';
      if (!src) return false;
      const rect = img.getBoundingClientRect();
      return (rect.width >= 24 && rect.height >= 24) || src.startsWith('blob:') || src.startsWith('data:image/');
    });
    return imgs;
  }

  function countAttachmentThumbnails() {
    const imgCount = getMainAreaPreviewImgs().length;
    const bgCount = queryAllDeep('div, span').filter((el) => {
      if (!isVisible(el) || isInSidebar(el)) return false;
      if (el.closest('[data-testid*="receive_message" i], [class*="receive-message" i], [class*="avatar" i], header, nav')) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 24 || rect.height < 24 || rect.width > 420 || rect.height > 420) return false;
      const bg = window.getComputedStyle(el).backgroundImage || '';
      return /url\(["']?(?:blob:|data:image\/|https?:\/\/[^"')]*(?:byteimg|douyinpic))/i.test(bg);
    }).length;
    return imgCount + bgCount;
  }

  function hasAttachmentPreview(beforeImgCount, fileNames) {
    if (countAttachmentThumbnails() > beforeImgCount) return true;
    const scope = getComposerRoot();
    if (!scope) return false;
    const text = normText(scope.innerText || scope.textContent || '');
    return fileNames.some((name) => name && text.includes(name));
  }

  async function waitForAttachmentPreview(beforeImgCount, fileNames, timeoutMs = 3500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (hasAttachmentPreview(beforeImgCount, fileNames)) return true;
      await sleep(350);
    }
    return false;
  }

  async function attachReferenceImages(inputEl, referenceImages) {
    if (!Array.isArray(referenceImages) || referenceImages.length === 0) {
      return { ok: true, confirmed: true, count: 0 };
    }

    const beforeCount = countAttachmentThumbnails();
    const files = referenceImages.map((img) => base64ToFile(img.base64, img.name, img.mimeType));
    const fileNames = files.map((f) => f.name);
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);

    const strategiesTried = [];

    // Strategy 1: Inject into matching file inputs (composer-associated first, then all matching)
    const fileInputs = queryAllDeep('input[type="file"]').filter((inp) => !inp.disabled);
    const imageMatch = (inp) => !inp.accept || /image|\.png|\.jpe?g|\.webp|\*/i.test(inp.accept);
    const orderedInputs = [
      ...fileInputs.filter((inp) => isInComposer(inp) && imageMatch(inp)),
      ...fileInputs.filter((inp) => !isInComposer(inp) && imageMatch(inp)),
    ];
    if (orderedInputs.length === 0 && fileInputs.length > 0) {
      orderedInputs.push(...fileInputs);
    }

    for (let i = 0; i < orderedInputs.length; i += 1) {
      const inp = orderedInputs[i];
      try {
        // Reset value tracker so React always processes change event
        try {
          inp.value = '';
        } catch {
          // Ignore if browser forbids resetting value
        }
        inp.files = dt.files;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true }));
        strategiesTried.push(`file_input_${i}`);
        if (await waitForAttachmentPreview(beforeCount, fileNames, 3500)) {
          return {
            ok: true,
            confirmed: true,
            count: files.length,
            strategy: `file_input_${i}`,
          };
        }
      } catch {
        strategiesTried.push(`file_input_${i}_err`);
      }
    }

    // Strategy 2: Drag-and-drop onto promptInput & composer container
    const dropTargets = [inputEl, getComposerRoot()].filter(Boolean);
    for (let i = 0; i < dropTargets.length; i += 1) {
      const target = dropTargets[i];
      try {
        for (const evtName of ['dragenter', 'dragover', 'drop']) {
          target.dispatchEvent(
            new DragEvent(evtName, {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
            }),
          );
        }
        strategiesTried.push(`drop_${i}`);
        if (await waitForAttachmentPreview(beforeCount, fileNames, 3500)) {
          return {
            ok: true,
            confirmed: true,
            count: files.length,
            strategy: `drop_${i}`,
          };
        }
      } catch {
        strategiesTried.push(`drop_${i}_err`);
      }
    }

    // Strategy 3: Paste ClipboardEvent onto promptInput
    try {
      inputEl.focus();
      const pasteEvt = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      inputEl.dispatchEvent(pasteEvt);
      strategiesTried.push('paste');
      if (await waitForAttachmentPreview(beforeCount, fileNames, 4000)) {
        return {
          ok: true,
          confirmed: true,
          count: files.length,
          strategy: 'paste',
        };
      }
    } catch {
      strategiesTried.push('paste_err');
    }

    return {
      ok: false,
      confirmed: false,
      count: files.length,
      strategiesTried,
      fileInputsCount: fileInputs.length,
      composerImgs: getMainAreaPreviewImgs()
        .slice(0, 6)
        .map((img) => ({
          src: (img.currentSrc || img.src || '').slice(0, 80),
          w: Math.round(img.getBoundingClientRect().width),
          h: Math.round(img.getBoundingClientRect().height),
        })),
      reason: 'attachment_preview_not_confirmed',
    };
  }

  // ============================================================================
  // Prompt Entry & Submit
  // ============================================================================
  function setPromptValue(el, value) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      el.textContent = '';
      if (document.execCommand) {
        document.execCommand('insertText', false, value);
      }
      if (normText(el.textContent) !== normText(value)) {
        el.textContent = value;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      }
    }
  }

  function findSendButton(inputEl) {
    const selectors = [
      'button[data-testid="chat_input_send_button"]',
      'button[data-testid*="send" i]',
      'button[aria-label*="发送" i]',
      'button[aria-label*="Send" i]',
      'button[type="submit"]',
    ];
    for (const sel of selectors) {
      const btn = queryAllDeep(sel).find((b) => isVisible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
      if (btn) return btn;
    }

    const container = inputEl?.closest('form, [class*="input" i], [class*="composer" i]') || document.body;
    return (
      queryAllDeep('button', container).find((b) => {
        if (!isVisible(b) || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
        const txt = normText(b.innerText || b.getAttribute('aria-label') || '');
        return /^(发送|生成|提交|Send)$/i.test(txt);
      }) || null
    );
  }

  // ============================================================================
  // Video Discovery, Progress Tracking & Extraction
  // ============================================================================
  function getVideoSrc(videoEl) {
    if (!videoEl) return '';
    if (videoEl.currentSrc) return videoEl.currentSrc;
    if (videoEl.src) return videoEl.src;
    const source = videoEl.querySelector('source[src]');
    return source?.src || '';
  }

  function collectAllVideos() {
    return queryAllDeep('video')
      .map((v) => ({ el: v, src: getVideoSrc(v) }))
      .filter((item) => Boolean(item.src));
  }

  function findLatestMessageText() {
    const selectors = [
      '[data-testid*="receive_message" i]',
      '[data-testid*="message_text_content" i]',
      '[class*="receive-message" i]',
      '[class*="assistant" i]',
      '[class*="message-content" i]',
    ];
    for (const sel of selectors) {
      const nodes = queryAllDeep(sel).filter(isVisible);
      if (nodes.length > 0) {
        return normText(nodes[nodes.length - 1].innerText || '');
      }
    }
    return '';
  }

  function detectFatalMessage(text) {
    if (!text) return null;
    if (/额度已用完|今日.*次数已用完|免费次数已达上限|次数已用尽|积分不足/.test(text)) {
      return `豆包视频额度/次数不足：${text.slice(0, 120)}`;
    }
    if (/内容违规|审核未通过|涉及敏感|不符合.*规范|无法生成该视频/.test(text)) {
      return `豆包审核/内容拦截：${text.slice(0, 120)}`;
    }
    if (/生成失败|视频生成失败|网络异常.*重试/.test(text)) {
      return `豆包报告视频生成失败：${text.slice(0, 120)}`;
    }
    return null;
  }

  function extractProgressText(text) {
    if (!text) return null;
    const m = text.match(/(排队中[^\n。]*|生成中\s*\d{1,3}%|正在生成[^\n。]{0,20}|\d{1,3}%\s*生成中)/);
    return m ? normText(m[1]).slice(0, 28) : null;
  }

  function isGeneratingNow() {
    const stopBtn = queryAllDeep('button, [role="button"]').find((b) => {
      if (!isVisible(b)) return false;
      const label = `${b.getAttribute('aria-label') || ''} ${normText(b.innerText)}`;
      return /^(停止|取消生成|Stop)$/i.test(label) || /停止生成|Stop generating/i.test(label);
    });
    if (stopBtn) return true;
    const latestText = findLatestMessageText();
    return /排队中|生成中|正在生成视频|正在创作/.test(latestText);
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
    }
    return btoa(parts.join(''));
  }

  function findNearbyDownloadUrl(videoEl) {
    let cur = videoEl.parentElement;
    for (let depth = 0; depth < 6 && cur && cur !== document.body; depth += 1) {
      const link = queryAllDeep('a[download], a[href*=".mp4"], a[href*="mime_type=video"]', cur).find(
        (a) => a.href && /^https?:\/\//i.test(a.href),
      );
      if (link) return link.href;
      cur = cur.parentElement;
    }
    return null;
  }

  const VIDEO_URL_RE =
    /^https?:\/\/[^\s"'<>]+(?:\.mp4|mime_type=video|vlabvod|douyinvod|volccdn|bytevcloud|tos-cn-v-|video_id=)/i;
  const COVER_IMAGE_RE = /\.(?:png|jpe?g|webp|gif|image)(?:\?|$)|~tplv-noop\.image|douyinpic\.com/i;

  function extractVideoUrlsFromReactProps(rootEl) {
    if (!rootEl) return [];
    const results = [];
    const seenUrls = new Set();
    const seenObjs = new WeakSet();
    let visitedNodes = 0;
    const MAX_NODES = 600;
    const MAX_DEPTH = 8;

    const recordUrl = (key, val) => {
      if (typeof val !== 'string' || !val.startsWith('http')) return;
      if (COVER_IMAGE_RE.test(val)) return;
      if (!VIDEO_URL_RE.test(val)) return;
      if (seenUrls.has(val)) return;
      seenUrls.add(val);
      results.push({ key: String(key || ''), url: val });
    };

    const walk = (obj, depth, keyHint) => {
      if (!obj || depth > MAX_DEPTH || visitedNodes >= MAX_NODES || results.length >= 16) return;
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

      const keys = Object.keys(obj);
      for (let i = 0; i < Math.min(keys.length, 50); i += 1) {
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

    const targets = [
      rootEl,
      ...queryAllDeep('[class*="block-video" i], [class*="video-player" i], [class*="video-hover" i]', rootEl),
    ];
    for (const el of targets) {
      if (visitedNodes >= MAX_NODES || results.length >= 16) break;
      const propKeys = Object.keys(el).filter((k) => k.startsWith('__reactProps$') || k.startsWith('__reactFiber$'));
      for (const pk of propKeys) {
        walk(el[pk], 0, pk);
      }
    }

    // Prioritize unwatermarked video URLs, then download/main/play URLs
    const rank = (k, url = '') => {
      if (/removeAiWatermark|unwatermarked/i.test(k) || /lr=unwatermarked/i.test(url)) return -1;
      if (/download/i.test(k)) return 0;
      if (/main_url|play_url|video_url/i.test(k)) return 1;
      if (/url|src/i.test(k)) return 2;
      return 3;
    };
    results.sort((a, b) => rank(a.key, a.url) - rank(b.key, b.url));
    return results;
  }

  function scanReactVideosViaMainWorld(timeoutMs = 1500) {
    return new Promise((resolve) => {
      const reqId = `rv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        resolve(val);
      };
      const timer = setTimeout(() => finish({ urls: [], propKeys: [] }), timeoutMs);
      const onMsg = (event) => {
        if (event.source !== window) return;
        const data = event.data;
        if (data && data.type === '__AGY_DOUBAO_REACT_VIDEOS_RESULT__' && data.reqId === reqId) {
          finish({
            urls: Array.isArray(data.urls) ? data.urls : [],
            propKeys: Array.isArray(data.propKeys) ? data.propKeys : [],
          });
        }
      };
      window.addEventListener('message', onMsg);
      window.postMessage({ type: '__AGY_DOUBAO_SCAN_REACT_VIDEOS__', reqId }, '*');
    });
  }

  async function extractVideoPayload(videoItem) {
    const { el, src } = videoItem || {};
    const width = el?.videoWidth || null;
    const height = el?.videoHeight || null;
    const durationSec =
      el && Number.isFinite(el.duration) && el.duration > 0 ? Number(el.duration.toFixed(2)) : null;
    const posterUrl = el?.poster || null;
    const downloadUrl = el ? findNearbyDownloadUrl(el) : null;

    if (src && src.startsWith('data:video/')) {
      const match = src.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        return {
          mimeType: match[1],
          videoBase64: match[2],
          videoUrl: null,
          downloadUrl,
          posterUrl,
          width,
          height,
          durationSec,
          userAgent: navigator.userAgent,
        };
      }
    }

    if (src && src.startsWith('blob:')) {
      try {
        const resp = await fetch(src);
        if (resp.ok) {
          const blob = await resp.blob();
          const buf = await blob.arrayBuffer();
          return {
            mimeType: blob.type || 'video/mp4',
            videoBase64: arrayBufferToBase64(buf),
            videoUrl: null,
            downloadUrl,
            posterUrl,
            width,
            height,
            durationSec,
            userAgent: navigator.userAgent,
          };
        }
      } catch {
        // MSE blob: cannot be fetched directly; fall through to React props fallback
      }
    }

    if (src && /^https?:\/\//i.test(src)) {
      return {
        mimeType: 'video/mp4',
        videoUrl: src,
        downloadUrl,
        posterUrl,
        width,
        height,
        durationSec,
        userAgent: navigator.userAgent,
      };
    }

    const mainWorld = await scanReactVideosViaMainWorld(1500);
    const reactUrls =
      mainWorld.urls.length > 0 ? mainWorld.urls : extractVideoUrlsFromReactProps(findLatestMessageContainer());
    if (reactUrls.length > 0) {
      const chosen = reactUrls[0].url;
      return {
        mimeType: 'video/mp4',
        videoUrl: chosen,
        downloadUrl: downloadUrl || (/download/i.test(reactUrls[0].key) ? chosen : null),
        posterUrl,
        width,
        height,
        durationSec,
        userAgent: navigator.userAgent,
      };
    }

    throw new Error('未能从 <video> 或 React 属性中提取可下载的视频地址。');
  }

  // ============================================================================
  // DOM Probe Summary
  // ============================================================================
  function probeDomSummary() {
    const mapBtn = (el) => ({
      tag: el.tagName.toLowerCase(),
      text: normText(el.innerText || el.textContent).slice(0, 48),
      aria: el.getAttribute('aria-label') || '',
      testid: el.getAttribute('data-testid') || '',
    });

    const buttons = queryAllDeep('button, [role="button"]')
      .filter(isVisible)
      .filter((el) => {
        const t = normText(el.innerText || el.textContent);
        const aria = el.getAttribute('aria-label') || '';
        const testid = el.getAttribute('data-testid') || '';
        return Boolean(t || aria || testid);
      });

    const mainButtons = buttons.filter((el) => !isInSidebar(el)).map(mapBtn);
    const allButtons = buttons.map(mapBtn);

    const fileInputs = queryAllDeep('input[type="file"]').map((inp) => ({
      accept: inp.accept || '',
      multiple: Boolean(inp.multiple),
      disabled: Boolean(inp.disabled),
    }));

    const videos = collectAllVideos().map(({ el, src }) => ({
      src: src.slice(0, 120),
      width: el.videoWidth || 0,
      height: el.videoHeight || 0,
      duration: Number.isFinite(el.duration) ? el.duration : null,
      readyState: el.readyState,
    }));

    const rawVideos = queryAllDeep('video').map((el) => ({
      src: (el.getAttribute('src') || el.src || '').slice(0, 140),
      currentSrc: (el.currentSrc || '').slice(0, 140),
      poster: (el.poster || '').slice(0, 140),
      className: String(el.className || '').slice(0, 80),
      width: el.videoWidth || el.clientWidth || 0,
      height: el.videoHeight || el.clientHeight || 0,
      readyState: el.readyState,
      parentTestId: el.parentElement?.getAttribute('data-testid') || '',
    }));

    const latestMsgEl = findLatestMessageContainer();
    const latestMessageSummary = latestMsgEl
      ? {
          text: normText(latestMsgEl.innerText || '').slice(0, 400),
          imgs: queryAllDeep('img', latestMsgEl)
            .filter(isVisible)
            .slice(0, 10)
            .map((img) => ({
              src: (img.currentSrc || img.src || '').slice(0, 140),
              width: img.naturalWidth || img.width || 0,
              height: img.naturalHeight || img.height || 0,
              className: String(img.className || '').slice(0, 80),
            })),
          links: queryAllDeep('a', latestMsgEl)
            .slice(0, 10)
            .map((a) => ({
              href: (a.href || '').slice(0, 140),
              download: a.getAttribute('download') || '',
              text: normText(a.innerText || '').slice(0, 40),
            })),
          videoLikeNodes: queryAllDeep(
            '[class*="video" i], [class*="player" i], [data-testid*="video" i], xg-video, canvas, iframe',
            latestMsgEl,
          )
            .slice(0, 15)
            .map((n) => {
              const r = n.getBoundingClientRect();
              return {
                tag: n.tagName.toLowerCase(),
                className: String(n.className || '').slice(0, 80),
                testid: n.getAttribute('data-testid') || '',
                text: normText(n.innerText || '').slice(0, 60),
                rect: { w: Math.round(r.width), h: Math.round(r.height) },
              };
            }),
          buttons: queryAllDeep('button, [role="button"]', latestMsgEl)
            .filter(isVisible)
            .slice(0, 20)
            .map(mapBtn),
          mediaUrlsInHtml: (
            (latestMsgEl.innerHTML || '').match(
              /https?:\/\/[^\s"'<>]+(?:\.mp4|mime_type=video|vlabvod|douyinvod|volccdn)[^\s"'<>]*/gi,
            ) || []
          )
            .slice(0, 6)
            .map((u) => u.slice(0, 220)),
        }
      : null;

    const promptInput = findPromptInput();
    const modelBtn = findModelTriggerButton();
    const ratioBtn = findRatioDurationTriggerButton();

    const composerEl = getComposerRoot();
    const mainAreaImgs = getMainAreaPreviewImgs()
      .slice(0, 10)
      .map((img) => ({
        src: (img.currentSrc || img.src || '').slice(0, 120),
        w: Math.round(img.getBoundingClientRect().width),
        h: Math.round(img.getBoundingClientRect().height),
      }));

    return {
      url: location.href,
      videoModeActive: isVideoModeActive(),
      currentModel: getActiveModelText(),
      currentRatioDuration: getActiveRatioDurationText(),
      modelTriggerFound: Boolean(modelBtn),
      ratioDurationTriggerFound: Boolean(ratioBtn),
      promptInput: promptInput
        ? {
            tag: promptInput.tagName.toLowerCase(),
            placeholder: promptInput.getAttribute('placeholder') || '',
            contentEditable: promptInput.isContentEditable,
          }
        : null,
      composerText: composerEl ? normText(composerEl.innerText || '').slice(0, 200) : '',
      mainAreaImgs,
      fileInputsCount: fileInputs.length,
      fileInputs: fileInputs.slice(0, 6),
      videosCount: videos.length,
      videos: videos.slice(0, 6),
      rawVideos: rawVideos.slice(0, 8),
      latestAssistantText: findLatestMessageText().slice(0, 400),
      latestMessageSummary,
      mainButtons: mainButtons.slice(0, 40),
      toolbarButtons: allButtons.slice(0, 20),
    };
  }

  function findLatestMessageContainer() {
    const selectors = [
      '[data-testid*="receive_message" i]',
      '[class*="receive-message" i]',
      '[data-testid*="message" i]',
      '[class*="assistant" i]',
    ];
    for (const sel of selectors) {
      const nodes = queryAllDeep(sel).filter((el) => isVisible(el) && !isInSidebar(el) && !isInComposer(el));
      if (nodes.length > 0) {
        return nodes[nodes.length - 1];
      }
    }
    return null;
  }

  function tryRevealVideoCard() {
    const msgEl = findLatestMessageContainer();
    if (!msgEl) return false;
    const playTarget =
      queryAllDeep('[class*="video-player-wrapper" i], [class*="block-video" i], img[class*="cover-" i]', msgEl).find(
        (el) => {
          if (!isVisible(el)) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 80 && r.height >= 60;
        },
      ) ||
      queryAllDeep('[class*="video" i], [class*="player" i], [data-testid*="video" i]', msgEl).find((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width >= 80 && r.height >= 60;
      }) ||
      queryAllDeep('img', msgEl).find((img) => {
        if (!isVisible(img)) return false;
        const r = img.getBoundingClientRect();
        return r.width >= 120 && r.height >= 80;
      }) ||
      queryAllDeep('button, [role="button"]', msgEl).find((b) => {
        if (!isVisible(b)) return false;
        const label = `${b.getAttribute('aria-label') || ''} ${normText(b.innerText)}`;
        return /播放|查看视频|展开|play/i.test(label);
      });
    if (playTarget) {
      playTarget.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));
      playTarget.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
      playTarget.click();
      return true;
    }
    return false;
  }

  // ============================================================================
  // Auto-Confirmation Helper (button click + conversational follow-up reply)
  // ============================================================================
  const CONFIRM_BUTTON_RE =
    /^(确认生成|开始生成|立即生成|确认并生成|继续生成|好的[，,]?开始生成|确认[，,]?生成|生成视频|确认)$/;
  const CONFIRM_PROMPT_RE =
    /确认|是否.*生成|请确认|开始生成|需要.*修改|需要.*调整|帮你生成|回复.*继续|可以开始|是否继续|满意吗|要不要.*生成|没问题.*开始/;

  function findAutoConfirmButton() {
    const msgContainers = queryAllDeep(
      '[data-testid*="receive_message" i], [class*="receive-message" i], [class*="assistant" i], [class*="message-content" i]',
    ).filter(isVisible);
    const scope = msgContainers.length > 0 ? msgContainers[msgContainers.length - 1] : document.body;

    const candidates = queryAllDeep('button, [role="button"]', scope).filter((el) => {
      if (!isVisible(el)) return false;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
      if (isInSidebar(el) || isInComposer(el)) return false;
      const t = normText(el.innerText || el.textContent);
      return t.length > 0 && t.length <= 16 && CONFIRM_BUTTON_RE.test(t);
    });

    candidates.sort((a, b) => normText(a.innerText).length - normText(b.innerText).length);
    return candidates[0] || null;
  }

  async function tryAutoConfirm({
    latestText,
    beforeText,
    lastConfirmedText,
    confirmCount,
    lastConfirmAt,
    idleConfirmChecks,
    appliedSettings,
  }) {
    const MAX_AUTO_CONFIRMS = 2;
    const COOLDOWN_MS = 6000;
    if (confirmCount >= MAX_AUTO_CONFIRMS) return null;
    if (Date.now() - lastConfirmAt < COOLDOWN_MS) return null;

    // Path A: Explicit confirmation button in the latest assistant message / main chat area
    const confirmBtn = findAutoConfirmButton();
    if (confirmBtn) {
      const btnText = normText(confirmBtn.innerText || confirmBtn.textContent);
      findClickable(confirmBtn).click();
      await sleep(500);
      if (!Array.isArray(appliedSettings.autoConfirmations)) {
        appliedSettings.autoConfirmations = [];
      }
      appliedSettings.autoConfirmations.push({
        kind: 'button',
        label: btnText,
        at: new Date().toISOString(),
      });
      return { didConfirm: true, kind: 'button', textSnapshot: latestText };
    }

    // Path B: Conversational confirmation question after generation goes idle with no video
    if (
      idleConfirmChecks >= 3 &&
      latestText &&
      latestText !== beforeText &&
      latestText !== lastConfirmedText &&
      CONFIRM_PROMPT_RE.test(latestText)
    ) {
      const activeInput = findPromptInput();
      if (!activeInput) return null;
      const reply = '确认，请直接开始生成视频。';
      setPromptValue(activeInput, reply);
      await sleep(250);
      const sendBtn = findSendButton(activeInput);
      if (sendBtn) {
        sendBtn.click();
      } else {
        activeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
        activeInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
      }
      await sleep(500);
      if (!Array.isArray(appliedSettings.autoConfirmations)) {
        appliedSettings.autoConfirmations = [];
      }
      appliedSettings.autoConfirmations.push({
        kind: 'reply',
        text: reply,
        promptPreview: latestText.slice(0, 100),
        at: new Date().toISOString(),
      });
      return { didConfirm: true, kind: 'reply', textSnapshot: latestText };
    }

    return null;
  }

  // ============================================================================
  // Job Execution
  // ============================================================================
  const jobs = new Map();

  async function runGenerationJob(jobId, payload) {
    const job = jobs.get(jobId);
    const warnings = [];
    const appliedSettings = {};

    try {
      assertNotBlocked();

      job.debug = { stage: 'ensure_video_mode' };
      const modeRes = await ensureVideoGenerationMode();
      appliedSettings.videoMode = modeRes;
      if (!modeRes.ok) {
        throw new Error(
          `未能进入豆包「视频生成」模式 (${modeRes.reason})，已中止发送以免消耗普通对话。domProbe=${JSON.stringify(probeDomSummary())}`,
        );
      }

      if (payload.model) {
        job.debug = { stage: 'set_model', value: payload.model };
        const modelRes = await setDoubaoModel(payload.model);
        appliedSettings.model = modelRes;
        if (!modelRes.ok) {
          warnings.push(`model (${payload.model}): ${modelRes.reason}`);
        } else if (modelRes.requiresUpgrade) {
          warnings.push(`model (${payload.model}): requiresUpgrade`);
        }
      }

      if (payload.aspectRatio || payload.duration != null) {
        job.debug = { stage: 'set_ratio_duration', aspectRatio: payload.aspectRatio, duration: payload.duration };
        const rdRes = await setRatioAndDuration(payload.aspectRatio, payload.duration);
        appliedSettings.ratioDuration = rdRes;
        if (!rdRes.ok) {
          if (rdRes.reason) warnings.push(`ratioDuration: ${rdRes.reason}`);
          if (rdRes.aspectRatio && !rdRes.aspectRatio.ok) {
            warnings.push(`aspectRatio (${payload.aspectRatio}): ${rdRes.aspectRatio.reason}`);
          }
          if (rdRes.duration && !rdRes.duration.ok) {
            warnings.push(`duration (${payload.duration}s): ${rdRes.duration.reason}`);
          }
        }
      }

      // Snapshot existing videos, React video URLs, and message text BEFORE submitting
      const beforeSrcs = new Set(collectAllVideos().map((v) => v.src));
      const beforeReactScan = await scanReactVideosViaMainWorld(1000);
      const beforeReactUrls = new Set((beforeReactScan.urls || []).map((item) => item.url));
      const beforeText = findLatestMessageText();

      job.debug = { stage: 'locate_prompt_input' };
      const inputEl = await waitForPromptInput(15000);
      if (!inputEl) {
        throw new Error('未找到豆包对话框输入框，请确认已登录并位于 https://www.doubao.com/chat/');
      }

      if (Array.isArray(payload.referenceImages) && payload.referenceImages.length > 0) {
        job.debug = { stage: 'attach_reference_images', count: payload.referenceImages.length };
        const attachRes = await attachReferenceImages(inputEl, payload.referenceImages);
        appliedSettings.referenceImages = attachRes;
        if (!attachRes.confirmed) {
          throw new Error(
            `参考图上传未确认成功 (${JSON.stringify(attachRes)})，已中止发送以免空图生成。`,
          );
        }
      }

      job.debug = { stage: 'fill_prompt' };
      setPromptValue(inputEl, payload.prompt);
      await sleep(300);

      if (payload.dryRun) {
        job.status = 'done';
        job.result = {
          dryRun: true,
          activeModel: getActiveModelText(),
          appliedSettings,
          warnings,
          domProbe: probeDomSummary(),
        };
        return;
      }

      job.debug = { stage: 'submit_prompt' };
      const sendBtn = findSendButton(inputEl);
      if (sendBtn) {
        sendBtn.click();
      } else {
        inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
        inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
      }

      const timeoutMs = Number(payload.timeoutMs || 300000);
      const deadline = Date.now() + timeoutMs;
      let stableReadyChecks = 0;
      let newVideo = null;
      let foundReactVideo = null;
      let confirmCount = 0;
      let lastConfirmAt = 0;
      let lastConfirmedText = '';
      let idleConfirmChecks = 0;
      let cardRevealCount = 0;
      let lastCardRevealAt = 0;

      job.debug = { stage: 'waiting_for_video', progressText: '生成中...' };
      while (Date.now() < deadline) {
        await sleep(1200);
        assertNotBlocked();

        const latestText = findLatestMessageText();
        if (latestText && latestText !== beforeText) {
          const fatal = detectFatalMessage(latestText);
          if (fatal) {
            throw new Error(fatal);
          }
        }

        const progressText = extractProgressText(latestText) || '生成中...';
        const generating = isGeneratingNow();

        const currentVideos = collectAllVideos();
        const found = currentVideos.find((item) => !beforeSrcs.has(item.src));
        if (found) {
          newVideo = found;
        }

        const hasBlockVideo = Boolean(
          findLatestMessageContainer()?.querySelector('[class*="block-video" i], [class*="video-player-wrapper" i]'),
        );

        if (!newVideo && !foundReactVideo && !generating && (hasBlockVideo || /你的视频生成好了|视频已生成|生成完成/.test(latestText))) {
          const liveScan = await scanReactVideosViaMainWorld(1200);
          const fresh = (liveScan.urls || []).find((item) => item?.url && !beforeReactUrls.has(item.url));
          if (fresh) {
            foundReactVideo = fresh;
            job.debug = { stage: 'extracting_video', src: fresh.url.slice(0, 80), key: fresh.key };
            break;
          }
        }

        if (
          !newVideo &&
          !foundReactVideo &&
          cardRevealCount < 2 &&
          Date.now() - lastCardRevealAt >= 3000 &&
          (hasBlockVideo || /你的视频生成好了|视频已生成|生成完成/.test(latestText))
        ) {
          if (tryRevealVideoCard()) {
            cardRevealCount += 1;
            lastCardRevealAt = Date.now();
            await sleep(900);
            const afterReveal = collectAllVideos().find((item) => !beforeSrcs.has(item.src));
            if (afterReveal) newVideo = afterReveal;
          }
        }

        if (!newVideo && !generating) {
          idleConfirmChecks += 1;
          const confirmResult = await tryAutoConfirm({
            latestText,
            beforeText,
            lastConfirmedText,
            confirmCount,
            lastConfirmAt,
            idleConfirmChecks,
            appliedSettings,
          });
          if (confirmResult?.didConfirm) {
            confirmCount += 1;
            lastConfirmAt = Date.now();
            lastConfirmedText = confirmResult.textSnapshot;
            idleConfirmChecks = 0;
            job.debug = {
              stage: 'waiting_for_video',
              generating: true,
              progressText: confirmResult.kind === 'button' ? '已自动点击确认...' : '已自动回复确认...',
              hasNewVideo: false,
              confirmCount,
            };
            continue;
          }
        } else {
          idleConfirmChecks = 0;
        }

        job.debug = {
          stage: 'waiting_for_video',
          generating,
          progressText,
          hasNewVideo: Boolean(newVideo),
          readyState: newVideo?.el?.readyState ?? null,
          confirmCount,
        };

        if (newVideo && (newVideo.el.readyState >= 1 || Boolean(newVideo.src)) && !generating) {
          stableReadyChecks += 1;
          if (stableReadyChecks >= 2) break;
        } else {
          stableReadyChecks = 0;
        }
      }

      if (!newVideo && !foundReactVideo) {
        const mainWorld = await scanReactVideosViaMainWorld(1500);
        const reactUrls =
          mainWorld.urls.length > 0 ? mainWorld.urls : extractVideoUrlsFromReactProps(findLatestMessageContainer());
        const fresh = reactUrls.find((item) => item?.url && !beforeReactUrls.has(item.url)) || reactUrls[0];
        if (fresh) {
          foundReactVideo = fresh;
        } else {
          throw new Error(`等待豆包生成视频超时（未检测到新 <video> 元素）。最后文本：${findLatestMessageText().slice(0, 200)}`);
        }
      }

      job.debug = { stage: 'extracting_video', src: newVideo?.src ? newVideo.src.slice(0, 80) : foundReactVideo?.url?.slice(0, 80) || 'react_props' };
      const extracted = foundReactVideo
        ? {
            mimeType: 'video/mp4',
            videoUrl: foundReactVideo.url,
            downloadUrl: /download|unwatermarked/i.test(foundReactVideo.key) ? foundReactVideo.url : null,
            posterUrl: null,
            width: null,
            height: null,
            durationSec: null,
            userAgent: navigator.userAgent,
          }
        : await extractVideoPayload(newVideo);

      job.status = 'done';
      job.result = {
        ...extracted,
        activeModel: getActiveModelText(),
        appliedSettings,
        warnings,
        text: findLatestMessageText(),
      };
    } catch (err) {
      job.status = 'error';
      job.error = err?.message || String(err);
    }
  }

  // ============================================================================
  // In-Page Control Island (Bottom-Right to avoid Doubao left sidebar)
  // ============================================================================
  function mountIsland() {
    if (document.getElementById('agy-doubao-island')) return;
    const root = document.createElement('div');
    root.id = 'agy-doubao-island';
    root.innerHTML = `
      <span class="agy-dot" data-state="offline"></span>
      <span class="agy-label">豆包视频外脑</span>
      <span class="agy-badge">Seedance 2.0 Mini</span>
      <span class="agy-status">连接中...</span>
      <button type="button" class="agy-btn" data-action="pause">暂停</button>
    `;
    root.querySelector('[data-action="pause"]').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'TOGGLE_PAUSE' }).then(renderIslandState).catch(() => {});
    });
    document.body.appendChild(root);

    chrome.runtime.sendMessage({ type: 'GET_ISLAND_STATE' }).then(renderIslandState).catch(() => {});
  }

  function renderIslandState(state) {
    const root = document.getElementById('agy-doubao-island');
    if (!root || !state) return;
    const dot = root.querySelector('.agy-dot');
    const badge = root.querySelector('.agy-badge');
    const status = root.querySelector('.agy-status');
    const pauseBtn = root.querySelector('[data-action="pause"]');

    if (badge && state.modelLabel) {
      badge.textContent = state.modelLabel;
    }
    if (state.paused) {
      dot.dataset.state = 'paused';
      status.textContent = '已暂停';
      pauseBtn.textContent = '恢复';
    } else if (!state.connected) {
      dot.dataset.state = 'offline';
      status.textContent = '未连接';
      pauseBtn.textContent = '暂停';
    } else if (state.busy) {
      dot.dataset.state = 'busy';
      status.textContent = state.busyLabel || '生成中...';
      pauseBtn.textContent = '暂停';
    } else {
      dot.dataset.state = 'online';
      status.textContent = '就绪';
      pauseBtn.textContent = '暂停';
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'PING') {
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'ISLAND_STATE') {
      mountIsland();
      renderIslandState(msg);
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'STATUS') {
      mountIsland();
      const baseResp = {
        url: location.href,
        title: document.title,
        videoModeActive: isVideoModeActive(),
        currentModel: getActiveModelText(),
        currentRatioDuration: getActiveRatioDurationText(),
        inputReady: Boolean(findPromptInput()),
      };
      if (!msg.probeDom) {
        sendResponse(baseResp);
        return false;
      }

      (async () => {
        const latestEl = findLatestMessageContainer();
        const hasCard = Boolean(
          latestEl?.querySelector('[class*="block-video" i], [class*="video-player-wrapper" i]'),
        );
        if (hasCard && collectAllVideos().length === 0) {
          tryRevealVideoCard();
          await sleep(1200);
        }
        const probe = probeDomSummary();
        probe.revealedVideos = collectAllVideos().map(({ el, src }) => ({
          src,
          width: el.videoWidth || 0,
          height: el.videoHeight || 0,
          duration: Number.isFinite(el.duration) ? el.duration : null,
          readyState: el.readyState,
        }));
        const mainWorld = await scanReactVideosViaMainWorld(1500);
        const fallbackUrls =
          mainWorld.urls.length > 0 ? mainWorld.urls : extractVideoUrlsFromReactProps(findLatestMessageContainer());
        probe.reactVideoUrls = fallbackUrls.slice(0, 8);
        probe.reactPropKeys = mainWorld.propKeys || [];
        const hoverBtns = queryAllDeep(
          '[class*="video-hover-button-group" i] button, [class*="video-hover-button-group" i] [role="button"], [class*="video-hover-button-group" i] a',
        )
          .filter(isVisible)
          .slice(0, 12)
          .map((b) => ({
            tag: b.tagName.toLowerCase(),
            text: normText(b.innerText || b.textContent).slice(0, 40),
            aria: b.getAttribute('aria-label') || '',
            href: b.getAttribute('href') || '',
          }));
        probe.hoverButtons = hoverBtns;
        baseResp.domProbe = probe;
        sendResponse(baseResp);
      })();
      return true;
    }

    if (msg.type === 'GEN_START') {
      const { jobId, payload } = msg;
      jobs.set(jobId, { status: 'running', debug: { stage: 'queued' } });
      runGenerationJob(jobId, payload);
      sendResponse({ accepted: true, jobId });
      return false;
    }

    if (msg.type === 'GEN_POLL') {
      const job = jobs.get(msg.jobId);
      if (!job) {
        sendResponse({ status: 'error', error: 'Unknown jobId' });
        return false;
      }
      if (job.status === 'done') {
        const res = job.result;
        jobs.delete(msg.jobId);
        sendResponse({ status: 'done', result: res });
        return false;
      }
      if (job.status === 'error') {
        const err = job.error;
        jobs.delete(msg.jobId);
        sendResponse({ status: 'error', error: err });
        return false;
      }
      sendResponse({ status: 'running', debug: job.debug });
      return false;
    }

    return false;
  });

  if (document.body) {
    mountIsland();
  } else {
    window.addEventListener('DOMContentLoaded', mountIsland, { once: true });
  }
})();
