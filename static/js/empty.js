import { icon } from "./icons.js";

export function emptyState(iconName, text, actionHtml = "") {
  return `<div class="empty-state">
    ${iconName ? icon(iconName, { size: 22, color: "var(--color-neutral-500)" }) : ""}
    <span>${text}</span>
    ${actionHtml}
  </div>`;
}
