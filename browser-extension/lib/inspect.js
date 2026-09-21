export const inspectSelectedElementExpression = String.raw`(() => {
  const sensitive = /token|code|password|secret|authorization|cookie|credential|session/i;
  const element = $0;
  let clone = null;
  let elementHtml = "";
  if (element) {
    const descendants = element.querySelectorAll("*").length;
    if (descendants <= 500) {
      clone = element.cloneNode(true);
      for (const node of [clone, ...clone.querySelectorAll("*")]) {
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)) {
          node.removeAttribute("value");
          if (node.tagName === "TEXTAREA") node.textContent = "";
        }
        for (const attribute of [...node.attributes]) {
          if (sensitive.test(attribute.name)) {
            node.removeAttribute(attribute.name);
            continue;
          }
          if (["href", "src", "action", "formaction"].includes(attribute.name.toLowerCase())) {
            try {
              const url = new URL(attribute.value, location.href);
              if (url.username || url.password) {
                url.username = "[redacted]";
                url.password = "";
              }
              for (const key of [...url.searchParams.keys()]) {
                if (sensitive.test(key)) url.searchParams.set(key, "[redacted]");
              }
              node.setAttribute(attribute.name, url.toString());
            } catch {}
          }
        }
      }
      elementHtml = clone.outerHTML.slice(0, 12000);
    } else {
      const tag = element.tagName?.toLowerCase() || "element";
      const identity = [element.id ? "#" + element.id : "", ...element.classList].join(".").slice(0, 500);
      elementHtml = "<" + tag + identity + " data-llm-mesh-truncated=\"" + descendants + " descendants\">" +
        String(element.textContent || "").slice(0, 11000) + "</" + tag + ">";
    }
  }
  return {
    source: "devtools-elements",
    kind: element ? "selected-element" : "page",
    title: document.title,
    pageUrl: location.href,
    selection: String(getSelection?.() || "").slice(0, 12000),
    element: elementHtml,
    capturedAt: new Date().toISOString(),
  };
})()`;
