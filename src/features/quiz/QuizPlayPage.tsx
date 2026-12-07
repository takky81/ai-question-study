// 解答画面: 出題・解答・記録・次へ・終了のオーケストレーション（1.7、2.4、2.5、3.3〜3.5、5.8、7.7、10.2、10.5、10.6）。
// 進行は sessionReducer に委ね、I/O は各フェーズの effect で行う。問題や記録の切り替わり後・アンマウント後に届いた古い応答は破棄する。
import {
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { KeywordNode } from "@/lib/keywordTree";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { AnswerFeedback } from "./AnswerFeedback";
import {
  getQuizQuestion,
  listOpenFlags,
  listQuizCandidates,
  listSubjectKeywords,
  recordAnswer,
  saveQuestionFlags,
} from "./api";
import { shuffleChoices } from "./choiceOrder";
import { ChoiceList } from "./ChoiceList";
import { FlagForm } from "./FlagForm";
import { DEFAULT_HANDEDNESS, type Handedness } from "./handedness";
import { HandednessToggle } from "./HandednessToggle";
import {
  createFlagSaver,
  type FlagSaveStatus,
  type FlagSaver,
} from "./flagAutosave";
import type { CheckboxFlagId } from "./flags";
import { QuestionStatsBar, type AnswerOutcome } from "./QuestionStatsBar";
import { parseRangeParams, toRangeParams } from "./range";
import {
  createInitialSession,
  nextQuestionId,
  sessionReducer,
  type SessionState,
} from "./session";
import { SessionSummary } from "./SessionSummary";
import { ShortcutHelpDialog } from "./ShortcutHelpDialog";
import type { ShortcutAction } from "./shortcuts";
import type { AnswerKind } from "./types";
import { useQuizShortcuts } from "./useQuizShortcuts";

const BUTTON = "tap-target focus-ring rounded border px-4 disabled:opacity-50";
// 判定後の「次へ」を固定する位置。右手用は右下、左手用は左下。モバイルは下部導線（AppLayout の lg:hidden）の上（5.10、5.11、11.6）。
// Tailwind が検出できるよう、クラス文字列は組み立てず完全なリテラルで持つ
function nextDockClass(side: Handedness): string {
  return side === "left"
    ? "fixed left-4 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 lg:left-6 lg:bottom-6"
    : "fixed right-4 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 lg:right-6 lg:bottom-6";
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// 成績表示に渡す正誤。判定後かつ選択ありのときだけ導く。「わからない」（choiceId が null）は不正解、
// 「？」エリアも通常どおり判定する。sessionReducer の answered と同じ式で、成績の数え方と一致させる（12.3、12.5、12.6、4.4）
function deriveOutcome(state: SessionState): AnswerOutcome | null {
  if (state.phase !== "judged" || state.selection === null) return null;
  const { choiceId } = state.selection;
  return choiceId !== null && choiceId === state.correctChoiceId
    ? "correct"
    : "incorrect";
}

type OpenFlags = {
  questionId: string;
  flags: CheckboxFlagId[];
  comment: string | null;
  saver: FlagSaver;
};

const IDLE: FlagSaveStatus = { kind: "idle" };
const noopSubscribe = () => () => {};

export function QuizPlayPage(): ReactElement | null {
  const headingId = useId();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const searchKey = searchParams.toString();
  const range = useMemo(
    () => parseRangeParams(new URLSearchParams(searchKey)),
    [searchKey],
  );
  const rangeKey = range === null ? null : toRangeParams(range).toString();

  const [state, dispatch] = useReducer(
    sessionReducer,
    undefined,
    createInitialSession,
  );
  const [candidatesLoaded, setCandidatesLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadTry, setLoadTry] = useState(0);
  const [keywords, setKeywords] = useState<readonly KeywordNode[]>([]);
  const [openFlags, setOpenFlags] = useState<OpenFlags | null>(null);
  const [flagsError, setFlagsError] = useState<string | null>(null);
  const [flagsTry, setFlagsTry] = useState(0);
  // 操作の配置。セッション中だけ保持し、reducer にも永続化にも載せない（11.2、11.7、11.9）
  const [side, setSide] = useState<Handedness>(DEFAULT_HANDEDNESS);
  // PC 向けの幅（下部導線を隠す lg 以上）では切り替えを出さず右手用で表示する。選んだ配置は狭い幅に戻ったときのために残す（11.10）
  const wide = useMediaQuery("(min-width: 1024px)");
  const shownSide: Handedness = wide ? "right" : side;
  const questionHeading = useRef<HTMLHeadingElement>(null);
  // 「次へ」「終了」の flush 待機中か。ボタンは disabled にせず（blur 直後の click を失わないため）二重クリックを無視する
  const leaving = useRef(false);
  // キーボードショートカットの一覧を表示しているか（13.9、13.10）
  const [helpOpen, setHelpOpen] = useState(false);

  // 範囲が不正なら範囲選択へ置換遷移する（1.7）
  useEffect(() => {
    if (range === null) void navigate("/quiz", { replace: true });
  }, [range, navigate]);

  // 候補を取得する。loadTry の増加で再取得する（10.5）
  useEffect(() => {
    if (range === null) return;
    let active = true;
    listQuizCandidates(range).then(
      (candidates) => {
        if (!active) return;
        setCandidatesLoaded(true);
        // 同率の順序はセッションごとの乱数で決める（2.3）。reducer を純粋に保つためここで作る
        const tieBreak = new Map(
          candidates.map((c) => [c.questionId, Math.random()]),
        );
        dispatch({ type: "candidatesLoaded", candidates, tieBreak });
      },
      (e: unknown) => {
        if (!active) return;
        setLoadError(messageOf(e));
        dispatch({ type: "loadFailed" });
      },
    );
    return () => {
      active = false;
    };
  }, [range, loadTry]);

  // キーワード（解説の階層パス用）を取得する
  useEffect(() => {
    if (range === null) return;
    let active = true;
    listSubjectKeywords(range.subjectId).then(
      (list) => {
        if (active) setKeywords(list);
      },
      () => {
        // キーワードは解説の補助表示のため、取得に失敗しても出題を続ける
      },
    );
    return () => {
      active = false;
    };
  }, [range]);

  // 読込中は次の問題を取得する。出題対象外（null）は飛ばす（2.4）
  const pendingId =
    candidatesLoaded && state.phase === "loading"
      ? nextQuestionId(state)
      : null;
  useEffect(() => {
    if (pendingId === null) return;
    let active = true;
    getQuizQuestion(pendingId).then(
      (question) => {
        if (!active) return;
        // 選択肢の表示順は取得のたびにここで1回だけ決める（14.1、14.2）。reducer を純粋に保つため乱数は外で使い、
        // 判定・再試行・配置の切り替えなどでは current を置き換えないので順序は変わらない（14.3）
        dispatch(
          question === null
            ? { type: "skipUnservable" }
            : {
                type: "questionLoaded",
                question: {
                  ...question,
                  choices: shuffleChoices(question.choices, Math.random),
                },
              },
        );
      },
      (e: unknown) => {
        if (!active) return;
        setLoadError(messageOf(e));
        dispatch({ type: "loadFailed" });
      },
    );
    return () => {
      active = false;
    };
  }, [pendingId]);

  // 記録中は record_answer を呼ぶ。再試行も selection に保持した同じ冪等キーで送る（3.3、3.4）
  const currentId = state.current?.id ?? null;
  const selection = state.selection;
  const clientAnswerId =
    state.recordStatus === "saving" && selection !== null
      ? selection.clientAnswerId
      : null;
  const selectionKind = selection?.kind ?? null;
  const selectionChoiceId = selection?.choiceId ?? null;
  useEffect(() => {
    if (clientAnswerId === null || currentId === null || selectionKind === null)
      return;
    let active = true;
    recordAnswer({
      clientAnswerId,
      questionId: currentId,
      choiceId: selectionChoiceId,
      kind: selectionKind,
    }).then(
      (result) => {
        if (active) dispatch({ type: "recordSucceeded", result });
      },
      () => {
        if (active) dispatch({ type: "recordFailed" });
      },
    );
    return () => {
      active = false;
    };
  }, [clientAnswerId, currentId, selectionKind, selectionChoiceId]);

  // 記録成功後に未解消フラグを取得する（7.7）
  const flagsQuestionId = state.recordStatus === "saved" ? currentId : null;
  useEffect(() => {
    if (flagsQuestionId === null) return;
    let active = true;
    setFlagsError(null);
    listOpenFlags(flagsQuestionId).then(
      (r) => {
        if (!active) return;
        // 判定後の問題ごとに自動保存キューを1つ作る（7.2、7.4〜7.6、7.9）
        const saver = createFlagSaver(
          { flags: r.flags, comment: r.comment },
          (s) => saveQuestionFlags(flagsQuestionId, s.flags, s.comment ?? ""),
        );
        setOpenFlags({ questionId: flagsQuestionId, ...r, saver });
      },
      (e: unknown) => {
        if (active) setFlagsError(messageOf(e));
      },
    );
    return () => {
      active = false;
    };
  }, [flagsQuestionId, flagsTry]);

  // 新しい問題が出たら問題文の見出しへフォーカスを移す（キーボード・読み上げの利用者向け）
  useEffect(() => {
    if (currentId !== null) questionHeading.current?.focus();
  }, [currentId]);

  const current = state.current;
  const flags =
    openFlags !== null && openFlags.questionId === currentId ? openFlags : null;
  const saver = flags?.saver ?? null;
  const flagStatus = useSyncExternalStore(
    saver?.subscribe ?? noopSubscribe,
    () => saver?.getStatus() ?? IDLE,
  );

  // キーボードショートカット（13.1〜13.15）。フックは早期 return より前で呼ぶ。onShortcut は下で宣言する関数
  useQuizShortcuts(
    {
      phase: state.phase,
      choiceCount: state.current?.choices.length ?? 0,
      helpOpen,
    },
    onShortcut,
  );

  if (range === null || rangeKey === null) return null;

  // 未送信・送信中のフラグ保存を待ってから遷移する。失敗なら遷移せず FlagForm の失敗表示と再試行を残す（7.6）
  async function leaveAfterFlush(go: () => void) {
    if (leaving.current) return;
    leaving.current = true;
    try {
      if (saver !== null && !(await saver.flush())) return;
      go();
    } finally {
      leaving.current = false;
    }
  }

  function answer(kind: AnswerKind, choiceId: string | null) {
    dispatch({
      type: "answered",
      kind,
      choiceId,
      clientAnswerId: crypto.randomUUID(),
    });
  }

  // ショートカットは既存の操作を呼ぶだけにして、記録・正誤・フラグの扱いをクリックと揃える（13.1、13.2、13.4、13.6）
  function onShortcut(action: ShortcutAction) {
    switch (action.type) {
      case "answer": {
        const choice = current?.choices[action.index - 1];
        if (choice !== undefined) answer(action.kind, choice.id);
        return;
      }
      case "unknown":
        answer("unknown", null);
        return;
      case "next":
        // 記録の完了までは進まない（13.13、3.5）。「次へ」ボタンと同じくフラグの保存を待ってから進む
        if (state.recordStatus === "saved")
          void leaveAfterFlush(() => dispatch({ type: "next" }));
        return;
      case "toggleHelp":
        setHelpOpen((open) => !open);
        return;
      case "closeHelp":
        setHelpOpen(false);
        return;
    }
  }

  // 読み込み失敗からの再試行。候補が未取得なら候補から、取得済みなら同じ候補で読込中へ戻して問題を取り直す
  function retryLoad() {
    setLoadError(null);
    if (candidatesLoaded)
      dispatch({
        type: "candidatesLoaded",
        candidates: state.candidates,
        tieBreak: state.tieBreak,
      });
    else setLoadTry((n) => n + 1);
  }

  const judged = state.phase === "judged";

  return (
    <section
      aria-labelledby={headingId}
      className="mx-auto flex w-full min-w-0 max-w-[40rem] flex-col gap-4"
    >
      {/* 狭い画面で横スクロールが出ないよう折り返す（10.2） */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-lg font-bold">
          出題
        </h2>
        {/* 配置の切り替えは解答中・判定後だけ、PC 向けの幅以外で出す（11.1、11.10） */}
        {!wide && (state.phase === "answering" || judged) && (
          <HandednessToggle value={side} onChange={setSide} />
        )}
        {state.phase !== "finished" && (
          <button
            type="button"
            onClick={() =>
              void leaveAfterFlush(() => void navigate(`/quiz?${rangeKey}`))
            }
            className={`${BUTTON} border-border`}
          >
            終了
          </button>
        )}
      </div>

      {state.phase === "finished" && (
        <SessionSummary
          answeredCount={state.summary.answered}
          correctCount={state.summary.correct}
          range={range}
        />
      )}

      {state.phase === "error" && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p role="alert" className="min-w-0 break-words text-warn">
            {loadError ?? "問題を読み込めませんでした"}
          </p>
          <button
            type="button"
            onClick={retryLoad}
            className={`${BUTTON} border-border`}
          >
            再試行
          </button>
        </div>
      )}

      {state.phase === "loading" && (
        <p className="text-text-muted">読み込み中…</p>
      )}

      {current !== null && (state.phase === "answering" || judged) && (
        <>
          {state.stats !== null && (
            <QuestionStatsBar
              stats={state.stats}
              outcome={deriveOutcome(state)}
            />
          )}
          <h3
            ref={questionHeading}
            tabIndex={-1}
            className="focus-ring min-w-0 whitespace-pre-wrap break-words text-base font-bold"
          >
            {current.stem}
          </h3>
          <ChoiceList
            choices={current.choices}
            selection={state.selection}
            correctChoiceId={state.correctChoiceId}
            disabled={judged}
            onAnswer={answer}
            side={shownSide}
          />
          <AnswerFeedback
            judged={judged}
            explanation={current.explanation}
            keywordIds={current.keywordIds}
            keywords={keywords}
          />
          {state.recordStatus === "saving" && (
            <p className="text-text-muted">解答を記録中…</p>
          )}
          {state.recordStatus === "failed" && (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <p role="alert" className="min-w-0 break-words text-warn">
                解答を記録できませんでした
              </p>
              <button
                type="button"
                onClick={() => dispatch({ type: "retryRecord" })}
                className={`${BUTTON} border-border`}
              >
                再試行
              </button>
            </div>
          )}
          {state.recordStatus === "saved" &&
            (flagsError !== null ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <p role="alert" className="min-w-0 break-words text-warn">
                  {flagsError}
                </p>
                <button
                  type="button"
                  onClick={() => setFlagsTry((n) => n + 1)}
                  className={`${BUTTON} border-border`}
                >
                  フラグを再取得
                </button>
              </div>
            ) : flags === null ? (
              <p className="text-text-muted">フラグを読み込み中…</p>
            ) : (
              <FlagForm
                key={current.id}
                initialFlags={flags.flags}
                initialComment={flags.comment}
                status={flagStatus}
                onChangeFlags={flags.saver.setFlags}
                onCommitComment={flags.saver.commitComment}
                onRetry={flags.saver.retry}
              />
            ))}
          {/* 「次へ」は判定後だけ表示する（5.8）。固定した「次へ」が最後の内容を覆わないよう末尾に余白を置く（5.11） */}
          {judged && (
            <>
              <div className={nextDockClass(shownSide)}>
                <button
                  type="button"
                  disabled={state.recordStatus !== "saved"}
                  onClick={() =>
                    void leaveAfterFlush(() => dispatch({ type: "next" }))
                  }
                  className={`${BUTTON} border-primary bg-primary font-bold text-bg`}
                >
                  次へ
                </button>
              </div>
              <div
                aria-hidden="true"
                data-testid="next-dock-spacer"
                className="h-20"
              />
            </>
          )}
        </>
      )}
      {/* ショートカットの一覧はどの状態でも開ける（13.9） */}
      <ShortcutHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
    </section>
  );
}
