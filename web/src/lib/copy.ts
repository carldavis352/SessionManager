// Puts text on the clipboard. A page served over plain http (on a private network) may not use the
// clipboard API, so the older way is tried after it.

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // The older way, below.
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.className = 'offscreen';
  document.body.append(area);
  area.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { /* not allowed here */ }
  area.remove();
  return copied;
}

/** A button that copies, and says so for a moment. */
export function copyButton(text: () => string, label = 'Copy', title?: string, className = 'subtle'): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  if (title) button.title = title;
  button.addEventListener('click', async event => {
    event.stopPropagation();
    button.textContent = (await copyText(text())) ? 'Copied' : 'Could not copy';
    setTimeout(() => { button.textContent = label; }, 1500);
  });
  return button;
}
