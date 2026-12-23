/** A random id; `crypto.randomUUID` is missing on pages opened over plain HTTP from another machine. */
export function randomId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
