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

  function findModelTriggerButton() {
    const candidates = queryAllDeep('button, [role="button"], div[tabindex], span[role="button"]').filter(isVisible);
    const hits = candidates.filter((el) => {
      if (el.closest('[role="dialog"], [role="menu"], [role="listbox"], .semi-popover-content')) return false;
      const t = normText(el.innerText || el.textContent);
      return t.length > 0 && t.length <= 42 && /模型\s*Seedance|Seedance\s*\d/i.test(t);
    });
    hits.sort((a, b) => normText(a.innerText).length - normText(b.innerText).length);
    return hits[0] || null;
  }

  function findRatioDurationTriggerButton() {
    const candidates = queryAllDeep('button, [role="button"], div[tabindex], span[role="button"]').filter(isVisible);
    const exactMatch = candidates.find((el) => {
      if (el.closest('[role="dialog"], [role="menu"], [role="listbox"], .semi-popover-content')) return false;
      const t = normText(el.innerText || el.textContent);
      return t.length > 0 && t.length <= 28 && /(\d+:\d+|自动)\s*[·•・|]\s*\d+s/i.test(t);
    });
    if (exactMatch) return exactMatch;

    // Fallback: look near model button for an "自动" or ratio capsule
    const modelBtn = findModelTriggerButton();
    const scope = modelBtn ? modelBtn.parentElement?.parentElement || document.body : document.body;
    return (
      queryAllDeep('button, [role="button"], div[tabindex]', scope).find((el) => {
        if (!isVisible(el)) return false;
        const t = normText(el.innerText || el.textContent).replace(/[>›»∨⌄]/g, '').trim();
        return /^(自动|\d+:\d+)$/i.test(t);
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

    const findVideoEntry = () =>
      queryAllDeep('button, [role="button"], [role="menuitem"], [role="option"], a, div, span')
        .filter((el) => {
          if (!isVisible(el)) return false;
          const t = normText(el.innerText || el.textContent);
          return t === '视频生成' || t === '生成视频' || t === 'AI 视频' || t === 'AI视频';
        })
        .sort((a, b) => (a.children?.length || 0) - (b.children?.length || 0))[0] || null;

    let entry = findVideoEntry();
    if (!entry) {
      // Try expanding "技能" / "更多" menus if video generation pill is tucked away
      const moreBtn = queryAllDeep('button, [role="button"]').find((el) => {
        if (!isVisible(el)) return false;
        const t = normText(el.innerText || el.textContent);
        return /^(技能|更多|工具|创作)$/.test(t);
      });
      if (moreBtn) {
        moreBtn.click();
        await sleep(350);
        entry = findVideoEntry();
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

  function findVisiblePopover(contentRegex) {
    const selectors = [
      '.semi-popover-content',
      '.semi-portal [role="menu"]',
      '.semi-portal [role="listbox"]',
      '.semi-portal [role="dialog"]',
      '[data-radix-popper-content-wrapper]',
      '[role="listbox"]',
      '[role="menu"]',
      '[role="dialog"]',
    ];
    for (const sel of selectors) {
      const hit = queryAllDeep(sel).find((el) => isVisible(el) && contentRegex.test(el.innerText || ''));
      if (hit) return hit;
    }
    // Fallback: locate a small floating container holding matching heading text
    const containers = queryAllDeep('div').filter((el) => {
      if (!isVisible(el)) return false;
      const st = window.getComputedStyle(el);
      if (st.position !== 'fixed' && st.position !== 'absolute') return false;
      const rect = el.getBoundingClientRect();
      if (rect.width < 120 || rect.width > 560 || rect.height < 80 || rect.height > 640) return false;
      return contentRegex.test(el.innerText || '');
    });
    containers.sort((a, b) => a.innerText.length - b.innerText.length);
    return containers[0] || null;
  }

  async function setDoubaoModel(targetModel) {
    const targetNorm = normalizeModelName(targetModel).toLowerCase();
    const trigger = findModelTriggerButton();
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

  function readDurationFromPopover(popover) {
    const slider = queryAllDeep('input[type="range"], [role="slider"]', popover).find(isVisible);
    if (slider) {
      const val = Number(slider.value ?? slider.getAttribute('aria-valuenow'));
      if (Number.isFinite(val) && val > 0) return val;
    }
    const labelMatch = (popover.innerText || '').match(/时长\s*(\d{1,2})\s*s/i);
    if (labelMatch) return Number(labelMatch[1]);
    return null;
  }

  async function setDurationInPopover(popover, targetDuration) {
    const desired = Math.min(Math.max(Math.round(Number(targetDuration)), 4), 15);
    const current = readDurationFromPopover(popover);
    if (current === desired) {
      return { ok: true, alreadySet: true, value: `${desired}s` };
    }

    // Strategy 1: Native range input
    const rangeInput = queryAllDeep('input[type="range"]', popover).find(isVisible);
    if (rangeInput) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(rangeInput, String(desired));
      else rangeInput.value = String(desired);
      rangeInput.dispatchEvent(new Event('input', { bubbles: true }));
      rangeInput.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(200);
      return { ok: true, value: `${desired}s`, actual: readDurationFromPopover(popover) };
    }

    // Strategy 2: Custom [role="slider"] or slider track
    const slider = queryAllDeep('[role="slider"]', popover).find(isVisible);
    const track =
      (slider && slider.parentElement) ||
      queryAllDeep('[class*="slider" i], [class*="track" i], [class*="rail" i]', popover).find((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width >= 80 && r.height <= 40;
      });

    if (track) {
      const min = Number(slider?.getAttribute('aria-valuemin') ?? 4);
      const max = Number(slider?.getAttribute('aria-valuemax') ?? 15);
      const span = Math.max(max - min, 1);
      const ratio = Math.min(Math.max((desired - min) / span, 0), 1);
      const rect = track.getBoundingClientRect();
      const clientX = rect.left + rect.width * ratio;
      const clientY = rect.top + rect.height / 2;

      for (const evtName of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        const Ctor = evtName.startsWith('pointer') ? PointerEvent : MouseEvent;
        track.dispatchEvent(
          new Ctor(evtName, {
            bubbles: true,
            cancelable: true,
            clientX,
            clientY,
            button: 0,
            buttons: evtName.endsWith('down') ? 1 : 0,
          }),
        );
      }
      await sleep(220);

      // Fine-tune with keyboard arrows if still slightly off
      let actual = readDurationFromPopover(popover);
      if (slider && actual !== null && actual !== desired) {
        slider.focus();
        for (let step = 0; step < 15 && actual !== desired; step += 1) {
          const key = actual < desired ? 'ArrowRight' : 'ArrowLeft';
          slider.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true }));
          slider.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, bubbles: true }));
          await sleep(80);
          const next = readDurationFromPopover(popover);
          if (next === actual) break;
          actual = next;
        }
      }

      if (actual === desired) {
        return { ok: true, value: `${desired}s`, actual };
      }
      return { ok: false, reason: 'duration_mismatch', desired, actual };
    }

    return { ok: false, reason: 'duration_slider_not_found' };
  }

  async function setRatioAndDuration(aspectRatio, duration) {
    const trigger = findRatioDurationTriggerButton();
    if (!trigger) return { ok: false, reason: 'ratio_duration_trigger_not_found' };

    trigger.click();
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
      const ratioCandidates = queryAllDeep('button, [role="button"], [role="radio"], [role="option"], div', popover)
        .filter((el) => {
          if (!isVisible(el)) return false;
          const t = normText(el.innerText || el.textContent);
          return t === targetRatio;
        })
        .sort((a, b) => (a.children?.length || 0) - (b.children?.length || 0));

      if (ratioCandidates.length > 0) {
        findClickable(ratioCandidates[0]).click();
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
    const ok =
      (!details.aspectRatio || details.aspectRatio.ok) && (!details.duration || details.duration.ok);
    return { ok, ...details };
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

  function countAttachmentThumbnails() {
    const input = findPromptInput();
    const scope = input ? input.closest('form, [class*="input" i], [class*="composer" i]') || document.body : document.body;
    return queryAllDeep('img', scope).filter((img) => {
      if (!isVisible(img)) return false;
      const src = img.currentSrc || img.src || '';
      if (!src) return false;
      if (img.closest('[class*="avatar" i], header, nav')) return false;
      return src.startsWith('blob:') || src.startsWith('data:image/') || img.width >= 32;
    }).length;
  }

  async function attachReferenceImages(inputEl, referenceImages) {
    if (!Array.isArray(referenceImages) || referenceImages.length === 0) {
      return { ok: true, count: 0 };
    }

    const beforeCount = countAttachmentThumbnails();
    const files = referenceImages.map((img) => base64ToFile(img.base64, img.name, img.mimeType));
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);

    let strategyUsed = null;

    // Strategy 1: Prefer file input associated with composer / video first-last frame slots
    const fileInputs = queryAllDeep('input[type="file"]').filter((inp) => !inp.disabled);
    const imageFileInput =
      fileInputs.find((inp) => !inp.accept || /image|\*/i.test(inp.accept)) || fileInputs[0];

    if (imageFileInput) {
      try {
        imageFileInput.files = dt.files;
        imageFileInput.dispatchEvent(new Event('change', { bubbles: true }));
        imageFileInput.dispatchEvent(new Event('input', { bubbles: true }));
        strategyUsed = 'file_input';
        await sleep(800);
      } catch {
        // Fall through to paste strategy
      }
    }

    // Strategy 2: Paste clipboard event on prompt input if no thumbnail appeared yet
    if (countAttachmentThumbnails() <= beforeCount) {
      inputEl.focus();
      const pasteEvt = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      inputEl.dispatchEvent(pasteEvt);
      strategyUsed = strategyUsed ? `${strategyUsed}+paste` : 'paste';
      await sleep(800);
    }

    // Wait up to 8s for thumbnails to render / finish upload
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (countAttachmentThumbnails() > beforeCount) {
        return { ok: true, count: files.length, strategy: strategyUsed };
      }
      await sleep(400);
    }

    return {
      ok: true,
      count: files.length,
      strategy: strategyUsed,
      warning: 'thumbnail_not_confirmed',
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

  async function extractVideoPayload(videoItem) {
    const { el, src } = videoItem;
    const width = el.videoWidth || null;
    const height = el.videoHeight || null;
    const durationSec = Number.isFinite(el.duration) && el.duration > 0 ? Number(el.duration.toFixed(2)) : null;
    const posterUrl = el.poster || null;
    const downloadUrl = findNearbyDownloadUrl(el);

    if (src.startsWith('blob:') || src.startsWith('data:video/')) {
      if (src.startsWith('data:video/')) {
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
      const resp = await fetch(src);
      if (!resp.ok) {
        throw new Error(`无法读取页面 blob 视频流 (HTTP ${resp.status})`);
      }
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

  // ============================================================================
  // DOM Probe Summary
  // ============================================================================
  function probeDomSummary() {
    const buttons = queryAllDeep('button, [role="button"]')
      .filter(isVisible)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        text: normText(el.innerText || el.textContent).slice(0, 48),
        aria: el.getAttribute('aria-label') || '',
        testid: el.getAttribute('data-testid') || '',
      }))
      .filter((b) => b.text || b.aria || b.testid);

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

    const promptInput = findPromptInput();
    const modelBtn = findModelTriggerButton();
    const ratioBtn = findRatioDurationTriggerButton();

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
      fileInputsCount: fileInputs.length,
      fileInputs: fileInputs.slice(0, 6),
      videosCount: videos.length,
      videos: videos.slice(0, 6),
      toolbarButtons: buttons.slice(0, 28),
    };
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
        warnings.push(`videoMode: ${modeRes.reason}`);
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

      // Snapshot existing videos and message text BEFORE submitting
      const beforeSrcs = new Set(collectAllVideos().map((v) => v.src));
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
        if (attachRes.warning) {
          warnings.push(`referenceImages: ${attachRes.warning}`);
        }
      }

      job.debug = { stage: 'fill_prompt' };
      setPromptValue(inputEl, payload.prompt);
      await sleep(300);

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

        job.debug = {
          stage: 'waiting_for_video',
          generating,
          progressText,
          hasNewVideo: Boolean(newVideo),
          readyState: newVideo?.el?.readyState ?? null,
        };

        if (newVideo && (newVideo.el.readyState >= 1 || Boolean(newVideo.src)) && !generating) {
          stableReadyChecks += 1;
          if (stableReadyChecks >= 2) break;
        } else {
          stableReadyChecks = 0;
        }
      }

      if (!newVideo) {
        throw new Error(`等待豆包生成视频超时（未检测到新 <video> 元素）。最后文本：${findLatestMessageText().slice(0, 200)}`);
      }

      job.debug = { stage: 'extracting_video', src: newVideo.src.slice(0, 80) };
      const extracted = await extractVideoPayload(newVideo);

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
      const resp = {
        url: location.href,
        title: document.title,
        videoModeActive: isVideoModeActive(),
        currentModel: getActiveModelText(),
        currentRatioDuration: getActiveRatioDurationText(),
        inputReady: Boolean(findPromptInput()),
      };
      if (msg.probeDom) {
        resp.domProbe = probeDomSummary();
      }
      sendResponse(resp);
      return false;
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
