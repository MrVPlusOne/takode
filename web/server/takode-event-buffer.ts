/**
 * The coordinator's recent Takode events, kept so a subscriber can catch up
 * from an event id, and the subscribers each new event is handed to.
 */

import type {
  TakodeEvent,
  TakodeEventDataByType,
  TakodeEventFor,
  TakodeEventSubscriber,
  TakodeEventType,
} from "./session-types.js";

export interface BufferedTakodeEventState {
  takodeSubscribers: Set<TakodeEventSubscriber>;
  takodeEventLog: TakodeEvent[];
  takodeEventNextId: number;
  takodeEventLogLimit: number;
}

export function emitBufferedTakodeEvent<E extends TakodeEventType>(
  state: BufferedTakodeEventState,
  deps: {
    getSessionNum?: (sessionId: string) => number | undefined;
    getSessionName?: (sessionId: string) => string | undefined;
  },
  sessionId: string,
  event: E,
  data: TakodeEventDataByType[E],
  actorSessionId?: string,
): number {
  const takodeEvent = {
    id: state.takodeEventNextId++,
    event,
    sessionId,
    sessionNum: deps.getSessionNum?.(sessionId) ?? -1,
    sessionName: deps.getSessionName?.(sessionId) ?? sessionId.slice(0, 8),
    ts: Date.now(),
    data,
    ...(actorSessionId ? { actorSessionId } : {}),
  } as TakodeEventFor<E>;

  state.takodeEventLog.push(takodeEvent);
  if (state.takodeEventLog.length > state.takodeEventLogLimit) {
    state.takodeEventLog.shift();
  }

  for (const sub of state.takodeSubscribers) {
    if (!sub.sessions.has(sessionId)) continue;
    try {
      sub.callback(takodeEvent);
    } catch {
      state.takodeSubscribers.delete(sub);
    }
  }
  return state.takodeEventNextId;
}

export function subscribeBufferedTakodeEvents(
  state: BufferedTakodeEventState,
  sessions: Set<string>,
  callback: (event: TakodeEvent) => void,
  sinceEventId?: number,
): () => void {
  const sub: TakodeEventSubscriber = { sessions, callback };
  state.takodeSubscribers.add(sub);

  if (sinceEventId !== undefined) {
    for (const evt of state.takodeEventLog) {
      if (evt.id <= sinceEventId || !sessions.has(evt.sessionId)) continue;
      try {
        callback(evt);
      } catch {
        state.takodeSubscribers.delete(sub);
        return () => {};
      }
    }
  }

  return () => {
    state.takodeSubscribers.delete(sub);
  };
}
