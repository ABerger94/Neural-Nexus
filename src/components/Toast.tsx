import { useEffect } from "react";
export default function Toast({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  useEffect(() => {
    if (!message) return;
    const t = window.setTimeout(onDismiss, 4200);
    return () => window.clearTimeout(t);
  }, [message, onDismiss]);
  if (!message) return null;
  const error = /failed|unable|unavailable|could not|error/i.test(message);
  return (
    <div className={`toast ${error ? "toast-error" : "toast-success"}`} role="status">
      <i />
      {message}
      <button onClick={onDismiss} aria-label="Dismiss notification">
        ×
      </button>
    </div>
  );
}
