import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { loginWithPrompt } from "./ui.js";
import typesafeExtension from "./extension-core.js";
export * from "./extension-core.js";
/** Native Pi registration; importing the root library does not load this module. */
export default function piTypeSafe(pi: ExtensionAPI): void {
  typesafeExtension(pi, { Text, loginWithPrompt });
}
