import { useEffect, useState } from 'react';

/** Copies a value to the clipboard and confirms it briefly; hosts paste these into other wallets. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // Clipboard access can be denied; the value stays visible and selectable.
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={`Copy ${label}`}
      className="st-btn st-small shrink-0"
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}
