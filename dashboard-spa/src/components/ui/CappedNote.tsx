/**
 * Says so when a list shows fewer rows than exist: "Showing the latest 500 of
 * 1,234 decisions." Renders nothing when the list is complete.
 */
export function CappedNote({ shown, total, what }: { shown: number; total: number; what: string }) {
  if (total <= shown) return null;
  return (
    <p className="text-xs text-text-muted mb-3">
      Showing the latest {shown.toLocaleString()} of {total.toLocaleString()} {what}.
    </p>
  );
}
