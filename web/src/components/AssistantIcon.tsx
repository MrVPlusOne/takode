/** A four-pointed sparkle: the assistant that keeps the Threads list in order. */
export function AssistantIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 2.5c.6 4.6 2.3 6.9 7 7.6-4.7.7-6.4 3-7 7.6-.6-4.6-2.3-6.9-7-7.6 4.7-.7 6.4-3 7-7.6z" />
      <path d="M19 15.5c.25 1.9.95 2.8 2.9 3.1-1.95.3-2.65 1.2-2.9 3.1-.25-1.9-.95-2.8-2.9-3.1 1.95-.3 2.65-1.2 2.9-3.1z" />
    </svg>
  );
}
