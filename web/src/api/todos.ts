import type {
  TodoCategoryMoveInput,
  TodoItemCreateInput,
  TodoItemEditInput,
  TodoItemMoveInput,
  TodoItemSummaries,
  TodoLinkedQuest,
  TodoState,
  TodoStateMutationResponse,
  TodoStatus,
} from "../../shared/todo-types.js";

const BASE = "/api";

async function request<T>(path: string, options?: { method?: "GET" | "POST" | "PATCH"; body?: object }): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method: options?.method ?? "GET",
    headers: options?.body ? { "Content-Type": "application/json" } : undefined,
    body: options?.body ? JSON.stringify(options.body) : undefined,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(typeof body.error === "string" && body.error ? body.error : response.statusText);
  }
  return response.json() as Promise<T>;
}

export const todoApi = {
  getTodoState: () => request<TodoState>("/todos"),

  getTodoItemSummaries: () => request<TodoItemSummaries>("/todos/item-summaries"),

  getTodoLinkedQuests: () => request<{ quests: TodoLinkedQuest[]; revision: number }>("/todos/linked-quests"),

  createTodoItem: (input: TodoItemCreateInput) =>
    request<TodoStateMutationResponse>("/todos/items", { method: "POST", body: input }),

  editTodoItem: (id: string, input: TodoItemEditInput) =>
    request<TodoStateMutationResponse>(`/todos/items/${encodeURIComponent(id)}`, { method: "PATCH", body: input }),

  setTodoItemStatus: (id: string, status: TodoStatus) =>
    request<TodoStateMutationResponse>(`/todos/items/${encodeURIComponent(id)}/status`, {
      method: "POST",
      body: { status },
    }),

  /** Set a due date (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, local time) or clear it with `null`. */
  setTodoItemDue: (id: string, due: string | null) =>
    request<TodoStateMutationResponse>(`/todos/items/${encodeURIComponent(id)}/due`, {
      method: "POST",
      body: { due },
    }),

  undoTodoCompletion: (id: string, token: string) =>
    request<TodoStateMutationResponse>(`/todos/items/${encodeURIComponent(id)}/completion-undo`, {
      method: "POST",
      body: { token },
    }),

  /** Undo an agent's stale fix, named by its index in `staleFixes` and when it was made. */
  undoTodoStaleFix: (id: string, index: number, at: number) =>
    request<TodoStateMutationResponse>(`/todos/items/${encodeURIComponent(id)}/stale-fix-undo`, {
      method: "POST",
      body: { index, at },
    }),

  moveTodoItem: (id: string, input: TodoItemMoveInput) =>
    request<TodoStateMutationResponse>(`/todos/items/${encodeURIComponent(id)}/move`, {
      method: "POST",
      body: input,
    }),

  archiveTodoItem: (id: string) =>
    request<TodoStateMutationResponse>(`/todos/items/${encodeURIComponent(id)}/archive`, {
      method: "POST",
      body: {},
    }),

  restoreTodoItem: (id: string) =>
    request<TodoStateMutationResponse>(`/todos/items/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      body: {},
    }),

  createTodoCategory: (name: string) =>
    request<TodoStateMutationResponse>("/todos/categories", { method: "POST", body: { name } }),

  renameTodoCategory: (id: string, name: string) =>
    request<TodoStateMutationResponse>(`/todos/categories/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: { name },
    }),

  moveTodoCategory: (id: string, input: TodoCategoryMoveInput) =>
    request<TodoStateMutationResponse>(`/todos/categories/${encodeURIComponent(id)}/move`, {
      method: "POST",
      body: input,
    }),

  archiveTodoCategory: (id: string) =>
    request<TodoStateMutationResponse>(`/todos/categories/${encodeURIComponent(id)}/archive`, {
      method: "POST",
      body: {},
    }),

  restoreTodoCategory: (id: string) =>
    request<TodoStateMutationResponse>(`/todos/categories/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      body: {},
    }),
};
