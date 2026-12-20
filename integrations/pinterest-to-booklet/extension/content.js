/* global bestFromSrcset */
// Adds a "+ Moodboard" button to any Pinterest image the pointer rests on. It sits below the
// "→ PhotoCraft" button, so both extensions can be installed together.

(() => {
  const MIN_SIZE = 120; // skip avatars, icons and tiny thumbnails
  const LABEL = "+ Moodboard";
  const btn = document.createElement("button");
  btn.className = "ptb-send";
  btn.type = "button";
  btn.textContent = LABEL;
  btn.hidden = true;
  document.documentElement.appendChild(btn);

  let target = null;
  let hideTimer = 0;

  function isPinImage(el) {
    if (!(el instanceof HTMLImageElement)) return false;
    const src = el.currentSrc || el.src || "";
    if (!/pinimg\.com\//.test(src)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= MIN_SIZE && r.height >= MIN_SIZE;
  }

  // Pinterest lays transparent overlays over pin images, so the element under the pointer is
  // rarely the <img>. Look through everything at that point instead.
  function imageAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === btn) return target;
      if (isPinImage(el)) return el;
    }
    return null;
  }

  function place(img) {
    const r = img.getBoundingClientRect();
    btn.style.top = `${Math.max(r.top, 0) + window.scrollY + 44}px`;
    btn.style.left = `${r.right + window.scrollX - 8}px`;
    btn.hidden = false;
  }

  document.addEventListener(
    "mousemove",
    (e) => {
      const img = imageAt(e.clientX, e.clientY);
      if (img) {
        clearTimeout(hideTimer);
        if (img !== target) {
          target = img;
          resetButton();
        }
        place(img);
      } else if (!btn.hidden) {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
          btn.hidden = true;
          target = null;
        }, 250);
      }
    },
    { passive: true }
  );

  window.addEventListener("scroll", () => target && !btn.hidden && place(target), { passive: true });

  function resetButton() {
    btn.textContent = LABEL;
    btn.className = "ptb-send";
    btn.disabled = false;
    btn.title = "";
  }

  // In a grid, the page URL is the board or search; the pin's own page is the link around the image.
  function pinUrlOf(img) {
    const a = img.closest('a[href*="/pin/"]');
    if (a) return new URL(a.getAttribute("href"), location.href).href;
    return /\/pin\//.test(location.pathname) ? location.href : "";
  }

  // Pinterest alt text is often an automatic description ("This may contain: …").
  function altOf(img) {
    return (img.alt || "").replace(/^this (may|might) contain:\s*/i, "").trim();
  }

  // A short title: the pin's own heading on a pin page, else the start of the alt text.
  function titleOf(img) {
    if (/\/pin\//.test(location.pathname)) {
      const h = document.querySelector("h1");
      if (h && h.textContent.trim()) return h.textContent.trim();
    }
    const alt = altOf(img);
    if (!alt) return "";
    const first = alt.split(/(?<=[.!?])\s/)[0];
    return first.length > 70 ? first.slice(0, 67).replace(/\s+\S*$/, "") + "…" : first;
  }

  btn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!target) return;
    btn.disabled = true;
    btn.textContent = "Sending…";
    const reply = await browser.runtime.sendMessage({
      type: "send-to-booklet",
      src: bestFromSrcset(target),
      pageUrl: location.href,
      pinUrl: pinUrlOf(target),
      title: titleOf(target),
      alt: altOf(target),
    });
    btn.disabled = false;
    if (reply && reply.ok) {
      btn.textContent = reply.short || "✓ Added";
      btn.className = "ptb-send ptb-ok";
      btn.title = reply.message || "";
    } else {
      btn.textContent = "✗ Failed";
      btn.className = "ptb-send ptb-err";
      btn.title = (reply && reply.error) || "unknown error";
    }
    setTimeout(resetButton, 2500);
  });

  // Pinterest navigates on mousedown/click on the pin; keep those from reaching it.
  for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup"]) {
    btn.addEventListener(type, (e) => e.stopPropagation());
  }
})();
