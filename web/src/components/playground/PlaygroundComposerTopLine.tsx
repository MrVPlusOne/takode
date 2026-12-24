import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "../../store.js";
import type { SessionNotification } from "../../types.js";
import { ComposerQuestionLine, ComposerWayBackLine } from "../ComposerYourTurn.js";

const SESSION_ID = "playground-composer-questions";
const QUESTIONS: SessionNotification[] = [
  {
    id: "n-line-1",
    category: "needs-input",
    timestamp: Date.now() - 40 * 60_000,
    messageId: "playground-line-1",
    summary: "Which milestone first?",
    questions: [
      { prompt: "Which milestone first?", suggestedAnswers: ["The level editor", "Two-player mode"] },
      { prompt: "When should it be playable?", suggestedAnswers: ["This week", "Next week"] },
      { prompt: "Who tries it first?", suggestedAnswers: ["Only me", "The whole group"] },
    ],
    done: false,
  },
  {
    id: "n-line-2",
    category: "needs-input",
    timestamp: Date.now() - 5 * 60_000,
    messageId: "playground-line-2",
    summary: "Keep the old save format readable after the change, or convert everything once?",
    suggestedAnswers: ["Keep it readable", "Convert once"],
    done: false,
  },
];

/** A collapsed message box with `children` as its top line. */
export function PlaygroundMessageBox({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-[14px] border border-cc-border bg-cc-input-bg">
      {children}
      <div className="px-4 py-1 text-sm leading-6 text-cc-muted">Type a message...</div>
    </div>
  );
}

/** Two open questions sharing the line; Go to and Back, Answer and the arrow work. */
export function PlaygroundComposerQuestions() {
  const root = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const [unfolded, setUnfolded] = useState(false);
  const [visited, setVisited] = useState<string | null>(null);
  const question = QUESTIONS[index]!;
  useEffect(() => {
    const set = (questions: SessionNotification[] | null) =>
      useStore.setState((state) => {
        const sessionNotifications = new Map(state.sessionNotifications);
        if (questions) sessionNotifications.set(SESSION_ID, questions);
        else sessionNotifications.delete(SESSION_ID);
        return { sessionNotifications };
      });
    set(QUESTIONS);
    return () => set(null);
  }, []);
  return (
    <PlaygroundMessageBox>
      <ComposerQuestionLine
        root={root}
        sessionId={SESSION_ID}
        threadKey="main"
        question={question}
        position={index + 1}
        count={QUESTIONS.length}
        unfolded={unfolded}
        atQuestion={question.id === visited}
        wayBack={
          visited
            ? { from: visited, leaveFor: () => {}, goBack: () => setVisited(null), forget: () => setVisited(null) }
            : undefined
        }
        onGo={() => {
          setUnfolded(false);
          setVisited(question.id);
        }}
        onToggle={() => setUnfolded(!unfolded)}
        onNext={() => setIndex((index + 1) % QUESTIONS.length)}
      />
    </PlaygroundMessageBox>
  );
}

/** What is left once the question the line went to is answered. */
export function PlaygroundComposerWayBack() {
  return (
    <PlaygroundMessageBox>
      <ComposerWayBackLine onBack={() => {}} onDismiss={() => {}} />
    </PlaygroundMessageBox>
  );
}
