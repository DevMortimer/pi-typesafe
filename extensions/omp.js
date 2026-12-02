import { wrap as wrapTextWithAnsi } from "@oh-my-pi/pi-tui/text/width";
import typesafeExtension from "../dist/extension-core.js";
import { loginWithPrompt } from "../dist/login.js";

export default function ompTypeSafe(pi) {
  const host = new Proxy(pi, {
    get(target, key) {
      if (key === "registerEntryRenderer") return (type, render) => pi.registerMessageRenderer(type, (message, options, theme) => render({ data: message.details }, options, theme));
      if (key === "appendEntry") return (customType, data) => {
        pi.appendEntry(customType, data);
        pi.sendMessage({ customType, content: "TypeSafe result", details: data, display: true, excludeFromContext: true });
      };
      return Reflect.get(target, key);
    },
  });
  typesafeExtension(host, {
    Text: class {
      constructor(text) { this.text = text; }
      render(width) { return wrapTextWithAnsi(this.text, width); }
      invalidate() {}
    },
    loginWithPrompt: (ctx, options) => loginWithPrompt(ctx, {
      ...options,
      prompt: label => ctx.ui.input(`${label} API key`, "Paste your API key", { secret: true }),
    }),
  });
}
