// Shared helpers: turn a Pinterest thumbnail URL into full-resolution candidates.
//
// Pinterest serves every pin from i.pinimg.com/<size>/aa/bb/cc/<hash>.<ext>, where <size> is
// 75x75_RS, 236x, 474x, 564x, 736x, 1200x or "originals". "originals" is the uploaded file, but
// its extension can differ from the thumbnail's (a .png original behind a .jpg thumbnail), so we
// offer several candidates and the bridge takes the first that downloads.

/* exported pinimgCandidates, bestFromSrcset */
function pinimgCandidates(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return [url];
  }
  if (!/(^|\.)pinimg\.com$/.test(u.hostname)) return [url];

  const m = u.pathname.match(/^\/[^/]+\/(.+?)\.(jpe?g|png|gif|webp)$/i);
  if (!m) return [url];
  const [, rest, ext] = m;
  const base = `${u.protocol}//i.pinimg.com`;
  const exts = [ext.toLowerCase(), "jpg", "png", "webp", "gif"].filter((e, i, a) => a.indexOf(e) === i);

  const out = exts.map((e) => `${base}/originals/${rest}.${e}`);
  out.push(`${base}/1200x/${rest}.${ext}`, `${base}/736x/${rest}.${ext}`, url);
  return out.filter((e, i, a) => a.indexOf(e) === i);
}

// The largest URL in an <img> srcset ("url 1x, url 2x, url 4x" or "url 236w, ...").
function bestFromSrcset(img) {
  const set = img.getAttribute("srcset");
  if (!set) return img.currentSrc || img.src;
  let best = null;
  let bestScore = -1;
  for (const part of set.split(",")) {
    const [src, desc = "1x"] = part.trim().split(/\s+/);
    const score = parseFloat(desc) || 1;
    if (src && score > bestScore) {
      best = src;
      bestScore = score;
    }
  }
  return best || img.currentSrc || img.src;
}
