/* global pinimgCandidates */
// Receives "add this image" requests (context menu or the on-page button) and hands them to the
// native bridge, which downloads the image into Booklet Builder's inbox.

const HOST = "booklet_bridge";

browser.runtime.onInstalled.addListener(() => {
  browser.contextMenus.create({
    id: "send-to-booklet",
    title: "Add image to Booklet moodboard",
    contexts: ["image"],
  });
});

browser.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "send-to-booklet" || !info.srcUrl) return;
  send({ src: info.srcUrl, pageUrl: info.pageUrl || (tab && tab.url) }).then(notify);
});

browser.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "send-to-booklet") return send(msg);
  return undefined;
});

async function send({ src, pageUrl, pinUrl, title, alt }) {
  const request = {
    action: "add",
    urls: pinimgCandidates(src),
    referer: pageUrl || "https://www.pinterest.com/",
    page: pinUrl || pageUrl || "",
    title: title || "",
    alt: alt || "",
  };
  try {
    const reply = await browser.runtime.sendNativeMessage(HOST, request);
    return reply && typeof reply === "object" ? reply : { ok: false, error: "empty reply from bridge" };
  } catch (e) {
    return {
      ok: false,
      error: `Could not reach the Booklet bridge (${e.message}). Run bridge/install.sh, then restart Firefox.`,
    };
  }
}

function notify(reply) {
  browser.notifications.create({
    type: "basic",
    iconUrl: "icons/icon.svg",
    title: reply.ok ? "Sent to Booklet moodboard" : "Booklet: not sent",
    message: reply.ok ? reply.message : reply.error,
  });
}
