// Runs in the page's own JavaScript world at document_start. Shadow roots can
// be attached after their host is already in the DOM, which a
// MutationObserver can't see, so report each new one to the content script.
(() => {
  const proto = Element.prototype;
  const original = proto.attachShadow;
  if ((original as { __saff?: boolean }).__saff) return;
  const patched = function (this: Element, init: ShadowRootInit) {
    const root = original.call(this, init);
    // Notify after the component has had a chance to fill it.
    queueMicrotask(() => this.dispatchEvent(new CustomEvent('safekran:shadow', { bubbles: true, composed: true })));
    return root;
  };
  (patched as { __saff?: boolean }).__saff = true;
  proto.attachShadow = patched;
})();
