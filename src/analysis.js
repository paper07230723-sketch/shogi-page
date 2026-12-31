import "./analysis.css";
import {
  AnalysisEngine,
  ENGINE_CONFIGS,
  clearSharedEngineCaches,
  getEngineId,
  isOutOfMemoryError,
} from "./analysis-engine.js";
import {
  AnalysisScheduler,
  determineWorkerCount,
} from "./analysis-scheduler.js";
import {
  createEvaluationChart,
  getSenteWinRate,
} from "./evaluation-chart.js";
import {
  Color,
  InitialPositionSFEN,
  Piece,
  Position,
  Record,
  PieceType,
  Square,
  importKIF,
  isPromotable,
  pieceTypeToStringForBoard,
  unpromotedPieceType,
  getBlackPlayerName,
  getWhitePlayerName,
} from "tsshogi";

const app = document.querySelector("#app");

if (!app) {
  throw new Error("棋譜解析画面の表示先が見つかりません。");
}

const MAX_KIF_CHARACTERS = 250_000;
const MAX_MOVE_COUNT = 3_000;
const ENGINE_STORAGE_KEY = "browser-strategy-shogi-ai-engine";
const ANALYSIS_RELOAD_STATE_KEY =
  "browser-strategy-shogi-ai-reload-state-v1";

const VALID_ANALYSIS_TIMES = ["1", "3", "5"];
const MAX_STUDY_PV_PLIES = 10;

const HAND_PIECES = [
  PieceType.ROOK,
  PieceType.BISHOP,
  PieceType.GOLD,
  PieceType.SILVER,
  PieceType.KNIGHT,
  PieceType.LANCE,
  PieceType.PAWN,
];

const PROMOTED_PIECE_TYPES = new Set([
  PieceType.PROM_PAWN,
  PieceType.PROM_LANCE,
  PieceType.PROM_KNIGHT,
  PieceType.PROM_SILVER,
  PieceType.HORSE,
  PieceType.DRAGON,
]);

const HOSHI_SQUARE_KEYS = new Set(["2,2", "2,5", "5,2", "5,5"]);

const SAMPLE_KIF_TEXT = `手合割：平手
先手：先手
後手：後手
手数----指手---------消費時間--
   1 ７六歩(77)
   2 ３四歩(33)
   3 ２六歩(27)
   4 ４四歩(43)
   5 ４八銀(39)
   6 ４二飛(82)
   7 ２五歩(26)
   8 ３三角(22)
   9 ６八玉(59)
  10 ６二玉(51)`;

const state = {
  record: null,
  moveNodes: [],
  loadedKifuText: "",
  analysisRunning: false,
  analysisCancelled: false,
  analysisResults: [],
  showChartMarkers: false,
  boardFlipped: false,
  kifuInputCollapsed: false,
  freePosition: Position.newBySFEN(InitialPositionSFEN.STANDARD),
  freeLastMove: null,
  branch: null,
  selection: null,
  legalTargets: [],
  pendingPromotion: null,
  studyRunning: false,
  studyCancelled: false,
  studyResult: null,
};

const enginePool = [];
let activeScheduler = null;
let activeAnalysisSession = null;
let activeStudySession = null;
let evaluationChart = null;

const element = (tag, className, text) => {
  const node = document.createElement(tag);

  if (className) {
    node.className = className;
  }

  if (text !== undefined) {
    node.textContent = text;
  }

  return node;
};

app.innerHTML = `
  <div class="analysis-page-shell">
    <header class="site-topbar">
      <div class="site-topbar-inner">
        <a class="topbar-brand" href="./index.html">
          <img class="topbar-brand-mark" src="./favicon-192x192.png" alt="" width="32" height="32" decoding="async" />
          <span class="topbar-brand-title">KifuScope</span>
        </a>

        <nav class="topbar-nav" aria-label="メインナビゲーション">
          <a class="topbar-nav-link" href="./index.html">ホーム</a>
          <a class="topbar-nav-link is-active" href="./analysis.html" aria-current="page">棋譜解析</a>
        </nav>
      </div>
    </header>

    <main class="analysis-shell">
      <header class="analysis-header">
        <div class="analysis-header-text">
          <h1>棋譜解析</h1>
          <p class="analysis-description">
            KIF形式の棋譜読み込みや、平手からの自由操作・AIエンジンによる形勢解析と最大10手先検討を行えます。
          </p>
        </div>
      </header>

      <section class="analysis-card analysis-input-card">
        <div class="analysis-input-header">
          <div class="analysis-input-heading">
            <h2>棋譜の読み込み</h2>
            <p class="analysis-input-help">
              KIF形式の棋譜テキストを貼り付けて読み込んでください（ブラウザ内で解析するため外部送信されません）。
            </p>
          </div>
          <button
            type="button"
            id="toggle-kifu-input"
            class="analysis-toggle-button"
            aria-expanded="true"
            aria-controls="analysis-input-body"
          >
            入力欄を折りたたむ
          </button>
        </div>

        <div id="analysis-input-body" class="analysis-input-body">
          <textarea
            id="kifu-input"
            class="analysis-kifu-input"
            placeholder="手合割：平手&#10;先手：先手&#10;後手：後手&#10;手数----指手---------消費時間--&#10;1 ７六歩(77)&#10;2 ３四歩(33)"
            spellcheck="false"
            aria-label="KIF棋譜テキスト"
          ></textarea>

          <div class="analysis-actions">
            <button
              type="button"
              id="load-kifu"
              class="analysis-button analysis-button--primary"
            >
              棋譜を読み込む
            </button>

            <button
              type="button"
              id="load-sample-kifu"
              class="analysis-button"
            >
              サンプル棋譜を入力
            </button>

            <button
              type="button"
              id="clear-kifu"
              class="analysis-button"
            >
              クリア
            </button>
          </div>
        </div>

        <div
          id="analysis-notice"
          class="analysis-notice"
          role="status"
          aria-live="polite"
        >
          棋譜テキストを貼り付けてください。
        </div>
      </section>

      <div class="analysis-layout">
        <section class="analysis-card analysis-board-card">
          <div class="analysis-board-header">
            <div class="analysis-board-title-group">
              <h2>盤面</h2>
              <div
                id="analysis-record-meta"
                class="analysis-record-meta tabular-nums"
              >
                棋譜はまだ読み込まれていません。
              </div>
            </div>
            <button
              type="button"
              id="flip-board"
              class="analysis-flip-button"
              aria-pressed="false"
            >
              盤面反転
            </button>
          </div>

          <div class="analysis-board-area">
            <div id="analysis-hand-top" class="hand-area hand-area--opponent">
              <div id="analysis-hand-white"></div>
            </div>

            <div class="board-frame">
              <div id="analysis-board-files" class="board-files" aria-hidden="true"></div>
              <div class="board-coord-corner" aria-hidden="true"></div>
              <div class="board-area">
                <div
                  id="analysis-board"
                  class="analysis-board"
                  role="grid"
                  aria-label="将棋盤"
                ></div>
                <div
                  id="analysis-board-empty-overlay"
                  class="analysis-board-empty-overlay"
                  hidden
                >
                  <p>KIF棋譜を読み込むと盤面と指し手が表示されます。</p>
                </div>
              </div>
              <div id="analysis-board-ranks" class="board-ranks" aria-hidden="true"></div>
            </div>

            <div id="analysis-hand-bottom" class="hand-area hand-area--player">
              <div id="analysis-hand-black"></div>
            </div>

            <div class="board-legend">
              <span class="legend-item"><span class="legend-swatch legend-swatch--to" aria-hidden="true"></span>1手前の移動先</span>
              <span class="legend-item"><span class="legend-swatch legend-swatch--from" aria-hidden="true"></span>移動前のマス</span>
              <span class="legend-item"><span class="legend-swatch legend-swatch--legal" aria-hidden="true"></span>移動可能なマス</span>
            </div>
          </div>

          <div
            id="analysis-promotion-bar"
            class="analysis-promotion-bar"
            role="region"
            aria-label="成りの確認"
            hidden
          >
            <span id="analysis-promotion-text" class="analysis-promotion-text"></span>
            <div class="analysis-promotion-actions">
              <button
                type="button"
                id="promote-confirm"
                class="analysis-button analysis-button--primary"
              >
                成る
              </button>
              <button
                type="button"
                id="promote-decline"
                class="analysis-button"
              >
                成らない
              </button>
              <button
                type="button"
                id="promote-cancel"
                class="analysis-button"
              >
                キャンセル
              </button>
            </div>
          </div>

          <div class="analysis-navigation" role="group" aria-label="局面移動">
            <button
              type="button"
              id="goto-first"
              class="analysis-button"
              disabled
            >
              最初
            </button>

            <button
              type="button"
              id="go-back"
              class="analysis-button"
              disabled
            >
              ◀ 戻る
            </button>

            <button
              type="button"
              id="go-forward"
              class="analysis-button"
              disabled
            >
              進む ▶
            </button>

            <button
              type="button"
              id="goto-last"
              class="analysis-button"
              disabled
            >
              最後
            </button>
          </div>

          <div
            id="analysis-position-status"
            class="analysis-position-status tabular-nums"
            aria-live="polite"
          >
            平手（自由操作） · 手番：先手
          </div>

          <div
            id="analysis-free-bar"
            class="analysis-branch-bar"
            role="region"
            aria-label="自由操作コントロール"
          >
            <span
              id="analysis-free-meta"
              class="analysis-branch-meta tabular-nums"
            >
              自由操作中（合法手の制限なし）
            </span>
            <div class="analysis-branch-actions">
              <button
                type="button"
                id="free-reset"
                class="analysis-button analysis-button--compact"
                disabled
              >
                平手に戻す
              </button>
            </div>
          </div>

          <div
            id="analysis-branch-bar"
            class="analysis-branch-bar"
            role="region"
            aria-label="一時分岐の操作"
            hidden
          >
            <span
              id="analysis-branch-meta"
              class="analysis-branch-meta tabular-nums"
            ></span>
            <div class="analysis-branch-actions">
              <button
                type="button"
                id="branch-undo"
                class="analysis-button analysis-button--compact"
              >
                1手戻す
              </button>
              <button
                type="button"
                id="branch-return"
                class="analysis-button analysis-button--compact"
              >
                元の棋譜に戻る
              </button>
            </div>
          </div>
        </section>

        <aside class="analysis-sidebar">
          <section class="analysis-card analysis-engine-card">
            <h2>AI棋譜解析</h2>

            <p class="analysis-engine-description">
              読み込んだ棋譜の各局面を、選択中のAIエンジンで探索して評価します。
            </p>

            <div class="analysis-engine-settings-grid">
              <label class="analysis-engine-field" for="analysis-engine-select">
                <span>使用エンジン</span>
                <select id="analysis-engine-select">
                  <option value="suishou">水匠</option>
                  <option value="mini">つようら王11mini</option>
                  <option value="micro">つようら王11micro</option>
                </select>
              </label>

              <label class="analysis-engine-field" for="analysis-think-time">
                <span>1局面の解析時間</span>
                <select id="analysis-think-time">
                  <option value="1" selected>1秒</option>
                  <option value="3">3秒</option>
                  <option value="5">5秒</option>
                </select>
              </label>
            </div>

            <div class="analysis-engine-actions">
              <button
                type="button"
                id="start-analysis"
                class="analysis-button analysis-button--primary"
                disabled
              >
                解析開始
              </button>

              <button
                type="button"
                id="stop-analysis"
                class="analysis-button"
                disabled
              >
                解析停止
              </button>
            </div>

            <div
              id="analysis-engine-status"
              class="analysis-notice"
              role="status"
              aria-live="polite"
            >
              棋譜を読み込むと解析を開始できます。
            </div>
          </section>

          <section class="analysis-card analysis-study-card" aria-labelledby="study-heading">
            <h2 id="study-heading">指定局面の検討（最大10手先）</h2>

            <p class="analysis-engine-description">
              上記の使用エンジンで1手ごとに指定時間探索し、最大10手先まで自動で分岐1手目から盤面に反映します（対応環境では2台並列で高速化）。
            </p>

            <div class="analysis-engine-actions">
              <button
                type="button"
                id="study-current-position"
                class="analysis-button analysis-button--primary"
              >
                この局面を検討
              </button>

              <button
                type="button"
                id="stop-study"
                class="analysis-button"
                disabled
              >
                検討停止
              </button>
            </div>

            <div
              id="analysis-study-status"
              class="analysis-notice"
              role="status"
              aria-live="polite"
            >
              現在の盤面（平手・自由操作や棋譜の局面）を「この局面を検討」で10手先まで調べられます。
            </div>

            <div
              id="analysis-study-result"
              class="analysis-study-result"
              hidden
            ></div>
          </section>

          <section class="analysis-card analysis-move-card">
            <div class="analysis-move-header">
              <h2>指し手一覧</h2>
              <span id="analysis-move-count" class="analysis-move-count tabular-nums">0手</span>
            </div>

            <div
              id="analysis-move-list"
              class="analysis-move-list"
            >
              <div class="analysis-placeholder">
                棋譜を読み込むと指し手が表示されます。
              </div>
            </div>
          </section>
        </aside>
      </div>

      <section class="analysis-card analysis-results-card" aria-labelledby="results-heading">
        <div class="analysis-results-card-header">
          <h2 id="results-heading">形勢グラフ・解析結果一覧</h2>
          <span class="analysis-results-hint">グラフの点や行をクリックするとその局面へ移動します</span>
        </div>

        <div
          id="analysis-progress"
          class="analysis-progress"
        >
          <div class="analysis-placeholder">
            解析を実行すると形勢グラフと各局面の評価値がここに表示されます。
          </div>
        </div>
      </section>
    </main>

    <footer class="analysis-footer">
      <div class="analysis-footer-inner">
        <span class="analysis-footer-brand">KifuScope</span>
        <nav class="analysis-footer-links" aria-label="フッターナビゲーション">
          <a href="./index.html">ホーム</a>
          <a href="./analysis.html">棋譜解析</a>
        </nav>
      </div>
    </footer>
  </div>
`;

const input = document.querySelector("#kifu-input");
const inputBody = document.querySelector("#analysis-input-body");
const toggleInputButton = document.querySelector("#toggle-kifu-input");
const loadButton = document.querySelector("#load-kifu");
const sampleButton = document.querySelector("#load-sample-kifu");
const clearButton = document.querySelector("#clear-kifu");

const notice = document.querySelector("#analysis-notice");
const meta = document.querySelector("#analysis-record-meta");
const board = document.querySelector("#analysis-board");
const boardFiles = document.querySelector("#analysis-board-files");
const boardRanks = document.querySelector("#analysis-board-ranks");
const boardEmptyOverlay = document.querySelector("#analysis-board-empty-overlay");
const flipBoardButton = document.querySelector("#flip-board");
const handTopContainer = document.querySelector("#analysis-hand-top");
const handBottomContainer = document.querySelector("#analysis-hand-bottom");
const moveList = document.querySelector("#analysis-move-list");
const moveCountLabel = document.querySelector("#analysis-move-count");
const positionStatus = document.querySelector("#analysis-position-status");

const firstButton = document.querySelector("#goto-first");
const backButton = document.querySelector("#go-back");
const forwardButton = document.querySelector("#go-forward");
const lastButton = document.querySelector("#goto-last");
const engineSelect = document.querySelector("#analysis-engine-select");
const thinkTimeSelect = document.querySelector("#analysis-think-time");
const startAnalysisButton = document.querySelector("#start-analysis");
const stopAnalysisButton = document.querySelector("#stop-analysis");
const engineStatus = document.querySelector("#analysis-engine-status");
const studyButton = document.querySelector("#study-current-position");
const stopStudyButton = document.querySelector("#stop-study");
const studyStatus = document.querySelector("#analysis-study-status");
const studyResultContainer = document.querySelector("#analysis-study-result");
const promotionBar = document.querySelector("#analysis-promotion-bar");
const promotionText = document.querySelector("#analysis-promotion-text");
const promoteConfirmButton = document.querySelector("#promote-confirm");
const promoteDeclineButton = document.querySelector("#promote-decline");
const promoteCancelButton = document.querySelector("#promote-cancel");
const branchBar = document.querySelector("#analysis-branch-bar");
const branchMeta = document.querySelector("#analysis-branch-meta");
const branchUndoButton = document.querySelector("#branch-undo");
const branchReturnButton = document.querySelector("#branch-return");
const freeBar = document.querySelector("#analysis-free-bar");
const freeMeta = document.querySelector("#analysis-free-meta");
const freeResetButton = document.querySelector("#free-reset");
const analysisProgress = document.querySelector("#analysis-progress");
engineSelect.value = getEngineId();

let pendingDisposePromise = Promise.resolve();

function setKifuInputCollapsed(collapsed) {
  state.kifuInputCollapsed = Boolean(collapsed);
  inputBody.hidden = state.kifuInputCollapsed;
  toggleInputButton.setAttribute(
    "aria-expanded",
    String(!state.kifuInputCollapsed)
  );
  toggleInputButton.textContent = state.kifuInputCollapsed
    ? "入力欄を開く"
    : "入力欄を折りたたむ";
}

function disposeEngineAt(workerIndex) {
  const existing = enginePool[workerIndex];
  enginePool[workerIndex] = null;

  if (!existing) return Promise.resolve();

  if (typeof existing.disposeAsync === "function") {
    return existing.disposeAsync().catch(() => {});
  }
  if (typeof existing.dispose === "function") {
    existing.dispose();
  }
  return Promise.resolve();
}

function disposeAllEngines() {
  const tasks = [];
  for (let index = 0; index < enginePool.length; index++) {
    tasks.push(disposeEngineAt(index));
  }
  enginePool.length = 0;
  pendingDisposePromise = Promise.allSettled(tasks).then(() => {});
  return pendingDisposePromise;
}

function getOrCreateEngine(workerIndex, engineId) {
  const existing = enginePool[workerIndex];

  if (
    existing &&
    !existing.disposed &&
    existing.phase !== "error" &&
    existing.phase !== "disposed" &&
    existing.engineId === engineId
  ) {
    return existing;
  }

  if (existing) {
    disposeEngineAt(workerIndex);
  }

  const engine = new AnalysisEngine({
    engineId,
    // 並列動作時に各エンジンの通知が上書きし合うのを防ぐため、
    // 解析中の表示はスケジューラ経由で1行に集約する
    onStatus: () => {},
  });

  enginePool[workerIndex] = engine;
  return engine;
}

function showNotice(message, type = "") {
  notice.className = "analysis-notice";

  if (type) {
    notice.classList.add(`analysis-notice--${type}`);
  }

  notice.textContent = message;
}

function isFreeMode() {
  return !state.record && !state.branch;
}

function getActivePosition() {
  if (state.branch) {
    return state.branch.record.position;
  }
  if (state.record) {
    return state.record.position;
  }
  return state.freePosition;
}

function isBoardInteractive() {
  return !state.analysisRunning && !state.studyRunning;
}

function getTargetPositionLabel() {
  if (state.branch) {
    if (state.branch.isFreeBase) {
      if (state.branch.cursor === 0) {
        return "元の自由盤面";
      }
      return state.branch.sourceLabel === "AI読み筋"
        ? `AI読み筋 ${state.branch.cursor}手目`
        : `一時分岐 +${state.branch.cursor}手`;
    }
    if (state.branch.cursor === 0) {
      return state.branch.basePly === 0
        ? "元の棋譜 開始局面"
        : `元の棋譜 ${state.branch.basePly}手目`;
    }
    return `一時分岐 +${state.branch.cursor}手（${state.branch.basePly + state.branch.cursor}手目相当）`;
  }
  if (!state.record) {
    return isFreeInitialHirate() ? "平手（自由盤面）" : "自由盤面";
  }
  return state.record.current.ply === 0
    ? "開始局面"
    : `${state.record.current.ply}手目`;
}

function clearSelection({ rerender = false } = {}) {
  const hadState =
    Boolean(state.selection) ||
    state.legalTargets.length > 0 ||
    Boolean(state.pendingPromotion);

  state.selection = null;
  state.legalTargets = [];
  state.pendingPromotion = null;
  renderPromotionBar();

  if (rerender && hadState) {
    renderBoard();
    renderFreeBar();
  }
}

function renderPromotionBar() {
  const pending = state.pendingPromotion;
  if (!pending) {
    promotionBar.hidden = true;
    promotionText.textContent = "";
    return;
  }

  const pieceName = pieceTypeToStringForBoard(pending.pieceType);
  promotionText.textContent = `${pending.to.file}${pending.to.rank}${pieceName}を成りますか？`;
  promotionBar.hidden = false;
}

function isFreeInitialHirate() {
  return (
    state.freePosition.sfen === InitialPositionSFEN.STANDARD &&
    state.freeLastMove === null
  );
}

function renderFreeBar() {
  if (!isFreeMode()) {
    freeBar.hidden = true;
    return;
  }

  const locked = state.analysisRunning || state.studyRunning;
  freeMeta.textContent = "自由操作中（合法手の制限なし）";
  freeResetButton.disabled = locked || isFreeInitialHirate();
  freeBar.hidden = false;
}

function renderBranchBar() {
  const branch = state.branch;
  if (!branch) {
    branchBar.hidden = true;
    branchMeta.textContent = "";
    return;
  }

  const sourceText = branch.sourceLabel ? `${branch.sourceLabel}` : "一時分岐";
  if (branch.isFreeBase) {
    branchMeta.textContent =
      `${sourceText} · 元の盤面から +${branch.moves.length}手 · 現在 ${branch.cursor}手目`;
    branchReturnButton.textContent = "元の盤面に戻る";
  } else {
    const baseLabel =
      branch.basePly === 0 ? "開始局面" : `${branch.basePly}手目`;
    branchMeta.textContent =
      `${sourceText} · 元の棋譜 ${baseLabel}から +${branch.moves.length}手 · 現在 ${branch.basePly + branch.cursor}手目相当`;
    branchReturnButton.textContent = "元の棋譜に戻る";
  }

  const locked = state.analysisRunning || state.studyRunning;
  branchUndoButton.disabled = locked || branch.moves.length === 0;
  branchReturnButton.disabled = locked;
  branchBar.hidden = false;
}

function updateControlStates() {
  const hasRecord = Boolean(state.record);
  const busy = state.analysisRunning || state.studyRunning;

  startAnalysisButton.disabled =
    !hasRecord || busy || Boolean(state.branch);
  stopAnalysisButton.disabled = !state.analysisRunning;

  studyButton.disabled = busy;
  stopStudyButton.disabled = !state.studyRunning;

  loadButton.disabled = busy;
  sampleButton.disabled = busy;
  clearButton.disabled = busy;
  thinkTimeSelect.disabled = busy;
  engineSelect.disabled = busy;

  renderFreeBar();
  renderBranchBar();
}

function freeMoveBoardPiece(fromFile, fromRank, toFile, toRank) {
  const pos = state.freePosition;
  const from = new Square(fromFile, fromRank);
  const to = new Square(toFile, toRank);
  const moving = pos.board.at(from);
  if (!moving) return;

  const target = pos.board.at(to);
  if (target && target.color === moving.color) return;

  let actionLabel = "移動";
  if (target) {
    if (target.type === PieceType.KING) {
      // 玉が盤上から消えて不正局面にならないよう入れ替える
      pos.board.swap(from, to);
      actionLabel = "入替";
    } else {
      pos.board.remove(from);
      pos.board.set(to, moving);
      pos.hand(moving.color).add(unpromotedPieceType(target.type), 1);
      actionLabel = "捕獲";
    }
  } else {
    pos.board.remove(from);
    pos.board.set(to, moving);
  }

  const sideMark = moving.color === Color.BLACK ? "▲" : "△";
  state.freeLastMove = {
    from: { file: fromFile, rank: fromRank },
    to: { file: toFile, rank: toRank },
    isDrop: false,
    label: `${sideMark}${toFile}${toRank}${pieceTypeToStringForBoard(moving.type)}（${actionLabel}）`,
  };

  clearSelection();
  renderPosition();
}

function freeDropHandPiece(pieceType, color, toFile, toRank) {
  const pos = state.freePosition;
  const to = new Square(toFile, toRank);
  if (pos.board.at(to)) return;
  if (pos.hand(color).count(pieceType) <= 0) return;

  pos.hand(color).reduce(pieceType, 1);
  pos.board.set(to, new Piece(color, pieceType));

  const sideMark = color === Color.BLACK ? "▲" : "△";
  state.freeLastMove = {
    from: null,
    to: { file: toFile, rank: toRank },
    isDrop: true,
    label: `${sideMark}${toFile}${toRank}${pieceTypeToStringForBoard(pieceType)}打`,
  };

  clearSelection();
  renderPosition();
}

function freeCycleSelectedPiece() {
  if (!isFreeMode() || !isBoardInteractive()) return;
  const sel = state.selection;
  if (sel?.kind !== "board") return;

  const sq = new Square(sel.file, sel.rank);
  const current = state.freePosition.board.at(sq);
  if (!current) {
    clearSelection({ rerender: true });
    return;
  }

  const origin = sel.cycleOrigin || {
    color: current.color,
    promoted: PROMOTED_PIECE_TYPES.has(current.type),
    step: 0,
  };

  const canTogglePromote =
    isPromotable(current.type) || PROMOTED_PIECE_TYPES.has(current.type);
  const cycleSteps = canTogglePromote ? 4 : 2;
  const nextStep = (origin.step + 1) % cycleSteps;

  const oppColor =
    origin.color === Color.BLACK ? Color.WHITE : Color.BLACK;
  const nextColor = canTogglePromote
    ? nextStep >= 2
      ? oppColor
      : origin.color
    : nextStep === 1
      ? oppColor
      : origin.color;
  const nextPromoted =
    canTogglePromote &&
    (nextStep % 2 === 1 ? !origin.promoted : origin.promoted);

  const basePiece = new Piece(nextColor, unpromotedPieceType(current.type));
  const nextPiece = nextPromoted ? basePiece.promoted() : basePiece;

  if (nextPiece.color === current.color && nextPiece.type === current.type) {
    return;
  }

  state.freePosition.board.set(sq, nextPiece);

  let actionLabel = "切替";
  if (canTogglePromote) {
    if (nextStep === 1) actionLabel = nextPromoted ? "成り" : "不成";
    else if (nextStep === 2) actionLabel = "相手駒";
    else if (nextStep === 3) {
      actionLabel = nextPromoted ? "相手駒・成り" : "相手駒・不成";
    } else actionLabel = "元に戻す";
  } else {
    actionLabel = nextStep === 1 ? "相手駒" : "元に戻す";
  }

  const sideMark = nextPiece.color === Color.BLACK ? "▲" : "△";
  state.selection = {
    kind: "board",
    file: sel.file,
    rank: sel.rank,
    pieceType: nextPiece.type,
    color: nextPiece.color,
    cycleOrigin: {
      ...origin,
      step: nextStep,
    },
  };
  state.freeLastMove = {
    from: null,
    to: { file: sel.file, rank: sel.rank },
    isDrop: false,
    label: `${sideMark}${sel.file}${sel.rank}${pieceTypeToStringForBoard(nextPiece.type)}（${actionLabel}）`,
  };

  renderPosition();
}

function canDropSelectedBoardPieceToHand() {
  return (
    isFreeMode() &&
    isBoardInteractive() &&
    state.selection?.kind === "board" &&
    state.selection.pieceType !== PieceType.KING
  );
}

function freeSendSelectedToHand(targetColor = null) {
  if (!isFreeMode() || !isBoardInteractive()) return;
  const sel = state.selection;
  if (sel?.kind !== "board" || sel.pieceType === PieceType.KING) return;

  const sq = new Square(sel.file, sel.rank);
  const current = state.freePosition.board.at(sq);
  if (!current || current.type === PieceType.KING) return;

  const destColor =
    targetColor === Color.BLACK || targetColor === Color.WHITE
      ? targetColor
      : current.color;

  state.freePosition.board.remove(sq);
  const baseType = unpromotedPieceType(current.type);
  state.freePosition.hand(destColor).add(baseType, 1);

  const destLabel = destColor === Color.BLACK ? "先手" : "後手";
  const sideMark = destColor === Color.BLACK ? "▲" : "△";
  state.freeLastMove = {
    from: { file: sel.file, rank: sel.rank },
    to: null,
    isDrop: false,
    label: `${sideMark}${pieceTypeToStringForBoard(baseType)}を${destLabel}の持ち駒へ`,
  };

  clearSelection();
  renderPosition();
}

function freeResetToHirate() {
  if (!isFreeMode() || !isBoardInteractive()) return;
  const fresh = Position.newBySFEN(InitialPositionSFEN.STANDARD);
  if (!fresh) return;
  state.freePosition = fresh;
  state.freeLastMove = null;
  clearSelection();
  renderPosition();
}

function computeLegalTargets(position, selection) {
  if (!position || !selection) return [];

  const targets = [];

  for (let file = 1; file <= 9; file++) {
    for (let rank = 1; rank <= 9; rank++) {
      const to = new Square(file, rank);
      const occupant = position.board.at(to);

      if (selection.kind === "board") {
        if (selection.file === file && selection.rank === rank) continue;
        if (occupant && occupant.color === selection.color) continue;

        const from = new Square(selection.file, selection.rank);
        const baseMove = position.createMove(from, to);
        if (!baseMove) continue;

        const plainValid = position.isValidMove(baseMove);
        let promoValid = false;
        if (isPromotable(selection.pieceType)) {
          const promoMove = baseMove.withPromote();
          promoValid = promoMove ? position.isValidMove(promoMove) : false;
        }

        if (plainValid || promoValid) {
          targets.push({
            file,
            rank,
            plainValid,
            promoValid,
            isCapture: Boolean(occupant),
          });
        }
      } else if (selection.kind === "hand") {
        if (occupant) continue;

        const dropMove = position.createMove(selection.pieceType, to);
        if (!dropMove) continue;

        const isValid = position.isValidMove(dropMove);
        const isPdm =
          selection.pieceType === PieceType.PAWN &&
          position.isPawnDropMate(dropMove);

        if (isValid && !isPdm) {
          targets.push({
            file,
            rank,
            plainValid: true,
            promoValid: false,
            isCapture: false,
          });
        }
      }
    }
  }

  return targets;
}

function ensureBranchFromCurrent({ sourceLabel = "一時分岐" } = {}) {
  if (!state.record && !state.branch) return null;

  if (state.branch) {
    // 途中まで戻した状態で別手を指したら、カーソル以降を切り詰めて上書き
    if (state.branch.cursor < state.branch.moves.length) {
      const keptMoves = state.branch.moves.slice(0, state.branch.cursor);
      const rebuilt = Record.newByUSI(`sfen ${state.branch.baseSfen}`);
      if (rebuilt instanceof Error) return null;

      for (const item of keptMoves) {
        const mv = rebuilt.position.createMoveByUSI(item.usi);
        if (!mv || !rebuilt.append(mv)) break;
      }

      state.branch.record = rebuilt;
      state.branch.moves = keptMoves;
      state.branch.cursor = keptMoves.length;
    }
    state.branch.sourceLabel = sourceLabel;
    return state.branch;
  }

  const basePly = state.record.current.ply;
  const baseSfen = state.record.position.sfen;
  const baseRecord = Record.newByUSI(`sfen ${baseSfen}`);
  if (baseRecord instanceof Error) return null;

  state.branch = {
    basePly,
    baseSfen,
    baseDisplayText:
      basePly === 0 ? "開始局面" : state.record.current.displayText,
    sourceLabel,
    record: baseRecord,
    moves: [],
    cursor: 0,
  };
  return state.branch;
}

function commitMove(move, { sourceLabel = "一時分岐" } = {}) {
  if ((!state.record && !state.branch) || !move || !isBoardInteractive()) return;

  const branch = ensureBranchFromCurrent({ sourceLabel });
  if (!branch) return;

  const appended = branch.record.append(move);
  if (!appended) {
    showNotice("その指し手は実行できませんでした。", "error");
    clearSelection({ rerender: true });
    return;
  }

  const nextIndex = branch.moves.length + 1;
  const from =
    move.from instanceof Square
      ? { file: move.from.file, rank: move.from.rank }
      : null;
  const to = { file: move.to.file, rank: move.to.rank };

  branch.moves.push({
    index: nextIndex,
    ply: branch.basePly + nextIndex,
    sfen: branch.record.position.sfen,
    usi: move.usi,
    displayText: branch.record.current.displayText,
    from,
    to,
    isDrop: from === null,
  });
  branch.cursor = branch.moves.length;

  clearSelection();
  renderPosition();
}

function resolvePendingPromotion(shouldPromote) {
  const pending = state.pendingPromotion;
  if (!pending) return;

  const move = shouldPromote ? pending.promotedMove : pending.baseMove;
  clearSelection();
  if (move) {
    commitMove(move, { sourceLabel: "一時分岐" });
  } else {
    renderBoard();
  }
}

function undoBranchMove() {
  if (!state.branch || !isBoardInteractive()) return;
  clearSelection();

  if (state.branch.moves.length === 0) {
    exitBranchToMain();
    return;
  }

  const nextMoves = state.branch.moves.slice(0, -1);
  if (nextMoves.length === 0) {
    exitBranchToMain();
    return;
  }

  const rebuilt = Record.newByUSI(`sfen ${state.branch.baseSfen}`);
  if (rebuilt instanceof Error) {
    exitBranchToMain();
    return;
  }

  for (const item of nextMoves) {
    const mv = rebuilt.position.createMoveByUSI(item.usi);
    if (!mv || !rebuilt.append(mv)) break;
  }

  state.branch.record = rebuilt;
  state.branch.moves = nextMoves;
  state.branch.cursor = nextMoves.length;
  renderPosition();
}

function exitBranchToMain({ targetPly = null } = {}) {
  clearSelection();

  if (!state.record) {
    state.branch = null;
    renderPosition();
    updateStudyPvSelection();
    return;
  }

  const restorePly =
    targetPly !== null
      ? targetPly
      : state.branch
        ? state.branch.basePly
        : state.record.current.ply;

  state.branch = null;
  state.record.goto(restorePly);
  renderPosition();
  updateStudyPvSelection();
}

function getActiveStudyPvStep() {
  const study = state.studyResult;
  const branch = state.branch;
  if (!study || !branch || !branch.studyId || branch.studyId !== study.id) {
    return null;
  }
  const prefixCount = study.prefixMoves?.length || 0;
  const step = branch.cursor - prefixCount;
  if (step < 1 || step > study.pvMoves.length) {
    return null;
  }
  return step;
}

function updateStudyPvSelection() {
  const activeStep = getActiveStudyPvStep();
  for (const btn of studyResultContainer.querySelectorAll(
    ".analysis-study-pv-button"
  )) {
    const selected =
      activeStep !== null && Number(btn.dataset.step) === activeStep;
    btn.classList.toggle("is-current", selected);
    if (selected) {
      btn.setAttribute("aria-current", "step");
    } else {
      btn.removeAttribute("aria-current");
    }
  }
}

function syncStudyBranch(
  study,
  { targetStep = null, autoCursorToFirst = false } = {}
) {
  if (!study || study.pvMoves.length === 0) return false;

  const isFreeBase = Boolean(study.isFreeBase);
  const basePly = isFreeBase ? 0 : study.targetBasePly;
  const baseSfen = study.branchBaseSfen || study.targetSfen;
  const baseDisplayText = isFreeBase
    ? "元の盤面"
    : basePly === 0
      ? "開始局面"
      : study.targetBaseDisplayText || `${basePly}手目`;

  const rebuilt = Record.newByUSI(`sfen ${baseSfen}`);
  if (rebuilt instanceof Error) {
    return false;
  }

  const combined = [];

  for (const prefixMove of study.prefixMoves || []) {
    const mv = rebuilt.position.createMoveByUSI(prefixMove.usi);
    if (!mv || !rebuilt.append(mv)) break;
    const from =
      mv.from instanceof Square
        ? { file: mv.from.file, rank: mv.from.rank }
        : null;
    combined.push({
      index: combined.length + 1,
      ply: basePly + combined.length + 1,
      sfen: rebuilt.position.sfen,
      usi: mv.usi,
      displayText: rebuilt.current.displayText,
      from,
      to: { file: mv.to.file, rank: mv.to.rank },
      isDrop: from === null,
    });
  }

  const prefixCount = combined.length;

  for (const pvMove of study.pvMoves) {
    const mv = rebuilt.position.createMoveByUSI(pvMove.usi);
    if (!mv || !rebuilt.append(mv)) break;
    const from =
      mv.from instanceof Square
        ? { file: mv.from.file, rank: mv.from.rank }
        : null;
    combined.push({
      index: combined.length + 1,
      ply: basePly + combined.length + 1,
      sfen: rebuilt.position.sfen,
      usi: mv.usi,
      displayText: rebuilt.current.displayText,
      from,
      to: { file: mv.to.file, rank: mv.to.rank },
      isDrop: from === null,
    });
  }

  if (combined.length <= prefixCount) return false;

  let nextCursor;
  if (targetStep !== null) {
    const clampedStep = Math.max(
      1,
      Math.min(targetStep, combined.length - prefixCount)
    );
    nextCursor = prefixCount + clampedStep;
  } else if (
    autoCursorToFirst ||
    !state.branch ||
    state.branch.studyId !== study.id
  ) {
    nextCursor = prefixCount + 1;
  } else {
    nextCursor = Math.max(0, Math.min(state.branch.cursor, combined.length));
  }

  rebuilt.goto(nextCursor);

  state.branch = {
    isFreeBase,
    studyId: study.id,
    basePly,
    baseSfen,
    baseDisplayText,
    sourceLabel: "AI読み筋",
    record: rebuilt,
    moves: combined,
    cursor: nextCursor,
  };

  renderPosition();
  updateStudyPvSelection();
  return true;
}

function applyStudyPvAsBranch(stepCount) {
  const study = state.studyResult;
  if (!study || !isBoardInteractive()) return;

  const count = Math.max(1, Math.min(stepCount, study.pvMoves.length));
  if (count === 0) return;

  clearSelection();

  const prefixCount = study.prefixMoves?.length || 0;
  if (
    state.branch &&
    state.branch.studyId === study.id &&
    state.branch.moves.length === prefixCount + study.pvMoves.length
  ) {
    state.branch.cursor = prefixCount + count;
    state.branch.record.goto(state.branch.cursor);
    renderPosition();
    updateStudyPvSelection();
    return;
  }

  if (!syncStudyBranch(study, { targetStep: count })) {
    showNotice("読み筋の分岐展開に失敗しました。", "error");
  }
}

function handleHandPieceClick(pieceType, color) {
  if (!isBoardInteractive()) return;

  const position = getActivePosition();
  if (!position) return;

  if (canDropSelectedBoardPieceToHand()) {
    freeSendSelectedToHand(color);
    return;
  }

  if (!isFreeMode() && color !== position.color) return;

  if (state.pendingPromotion) {
    state.pendingPromotion = null;
    renderPromotionBar();
  }

  if (
    state.selection?.kind === "hand" &&
    state.selection.pieceType === pieceType &&
    state.selection.color === color
  ) {
    clearSelection({ rerender: true });
    return;
  }

  const nextSelection = { kind: "hand", pieceType, color };
  state.selection = nextSelection;
  state.legalTargets = isFreeMode()
    ? []
    : computeLegalTargets(position, nextSelection);
  renderBoard();
  renderFreeBar();
}

function handleSquareClick(file, rank) {
  if (!isBoardInteractive()) return;

  const position = getActivePosition();
  if (!position) return;

  if (state.pendingPromotion) {
    state.pendingPromotion = null;
    renderPromotionBar();
  }

  const clickedPiece = position.board.at(new Square(file, rank));

  if (isFreeMode()) {
    if (state.selection) {
      if (
        state.selection.kind === "board" &&
        state.selection.file === file &&
        state.selection.rank === rank
      ) {
        freeCycleSelectedPiece();
        return;
      }

      if (state.selection.kind === "board") {
        if (clickedPiece && clickedPiece.color === state.selection.color) {
          state.selection = {
            kind: "board",
            file,
            rank,
            pieceType: clickedPiece.type,
            color: clickedPiece.color,
          };
          renderBoard();
          renderFreeBar();
          return;
        }
        freeMoveBoardPiece(state.selection.file, state.selection.rank, file, rank);
        return;
      }

      if (state.selection.kind === "hand") {
        if (!clickedPiece) {
          freeDropHandPiece(
            state.selection.pieceType,
            state.selection.color,
            file,
            rank
          );
          return;
        }
        state.selection = {
          kind: "board",
          file,
          rank,
          pieceType: clickedPiece.type,
          color: clickedPiece.color,
        };
        renderBoard();
        renderFreeBar();
        return;
      }
    }

    if (clickedPiece) {
      state.selection = {
        kind: "board",
        file,
        rank,
        pieceType: clickedPiece.type,
        color: clickedPiece.color,
      };
      renderBoard();
      renderFreeBar();
    }
    return;
  }

  if (state.selection) {
    // 同じマスをクリックした場合は選択解除
    if (
      state.selection.kind === "board" &&
      state.selection.file === file &&
      state.selection.rank === rank
    ) {
      clearSelection({ rerender: true });
      return;
    }

    const target = state.legalTargets.find(
      (item) => item.file === file && item.rank === rank
    );

    if (target) {
      if (state.selection.kind === "hand") {
        const dropMove = position.createMove(
          state.selection.pieceType,
          new Square(file, rank)
        );
        if (dropMove && position.isValidMove(dropMove)) {
          commitMove(dropMove, { sourceLabel: "一時分岐" });
        } else {
          clearSelection({ rerender: true });
        }
        return;
      }

      const from = new Square(state.selection.file, state.selection.rank);
      const to = new Square(file, rank);
      const baseMove = position.createMove(from, to);
      if (!baseMove) {
        clearSelection({ rerender: true });
        return;
      }

      const promotedMove = isPromotable(state.selection.pieceType)
        ? baseMove.withPromote()
        : null;

      if (target.plainValid && target.promoValid && promotedMove) {
        state.pendingPromotion = {
          from: { file: state.selection.file, rank: state.selection.rank },
          to: { file, rank },
          pieceType: state.selection.pieceType,
          baseMove,
          promotedMove,
        };
        renderPromotionBar();
        return;
      }

      if (!target.plainValid && target.promoValid && promotedMove) {
        commitMove(promotedMove, { sourceLabel: "一時分岐" });
        return;
      }

      if (target.plainValid) {
        commitMove(baseMove, { sourceLabel: "一時分岐" });
        return;
      }
    }
  }

  // 手番側の自分の駒をクリックした場合は選択・切替
  if (clickedPiece && clickedPiece.color === position.color) {
    const nextSelection = {
      kind: "board",
      file,
      rank,
      pieceType: clickedPiece.type,
      color: clickedPiece.color,
    };
    state.selection = nextSelection;
    state.legalTargets = computeLegalTargets(position, nextSelection);
    renderBoard();
    return;
  }

  clearSelection({ rerender: true });
}

function updateNavigation() {
  const available = Boolean(state.record || state.branch);
  const currentPly = state.branch
    ? state.branch.cursor
    : state.record
      ? state.record.current.ply
      : 0;
  const totalPly = state.branch
    ? state.branch.moves.length
    : available
      ? state.record.length
      : 0;

  firstButton.disabled = !available || currentPly === 0;
  backButton.disabled = !available || currentPly === 0;

  forwardButton.disabled = !available || currentPly >= totalPly;
  lastButton.disabled = !available || currentPly >= totalPly;
}

function renderBoardCoordinates() {
  const files = state.boardFlipped
    ? ["1", "2", "3", "4", "5", "6", "7", "8", "9"]
    : ["9", "8", "7", "6", "5", "4", "3", "2", "1"];

  const ranks = state.boardFlipped
    ? ["九", "八", "七", "六", "五", "四", "三", "二", "一"]
    : ["一", "二", "三", "四", "五", "六", "七", "八", "九"];

  const fileNodes = files.map((file) =>
    element("span", "board-coord-file", file)
  );
  const rankNodes = ranks.map((rank) =>
    element("span", "board-coord-rank", rank)
  );

  boardFiles.replaceChildren(...fileNodes);
  boardRanks.replaceChildren(...rankNodes);
}

function renderHand(color, targetContainer, label, { isOpponent }) {
  const activePosition = getActivePosition();
  const isTurn =
    Boolean(activePosition) && activePosition.color === color;
  const isDropTarget = canDropSelectedBoardPieceToHand();
  const canInteract =
    isBoardInteractive() && (isFreeMode() || isTurn);

  targetContainer.dataset.handColor = color;
  targetContainer.className = `hand-area ${
    isOpponent ? "hand-area--opponent" : "hand-area--player"
  }${isTurn ? " is-active-turn" : ""}${isDropTarget ? " is-drop-target" : ""}`;

  const wrapper = element("div");
  wrapper.id =
    color === Color.WHITE ? "analysis-hand-white" : "analysis-hand-black";

  const header = element("div", "hand-header");
  header.appendChild(element("h3", "hand-title", `${label}の持ち駒`));
  if (isDropTarget) {
    header.appendChild(
      element("span", "hand-drop-hint", "タップしてここに入れる")
    );
  } else if (isTurn) {
    header.appendChild(
      element("span", "hand-turn-indicator", "手番")
    );
  }
  wrapper.appendChild(header);

  const piecesContainer = element("div", "hand-pieces");

  if (!activePosition) {
    piecesContainer.appendChild(
      element("span", "analysis-hand-empty", "なし")
    );
    wrapper.appendChild(piecesContainer);
    targetContainer.replaceChildren(wrapper);
    return;
  }

  const hand = activePosition.hand(color);
  let hasPieces = false;

  for (const type of HAND_PIECES) {
    const count = hand.count(type);

    if (count <= 0) continue;

    hasPieces = true;

    const isSelected =
      state.selection?.kind === "hand" &&
      state.selection.pieceType === type &&
      state.selection.color === color;

    const item = element(
      canInteract ? "button" : "span",
      `hand-piece-badge${canInteract ? " is-interactive" : ""}${isSelected ? " is-selected" : ""}`
    );

    if (canInteract) {
      item.type = "button";
      item.setAttribute("aria-pressed", String(isSelected));
      item.setAttribute(
        "aria-label",
        isDropTarget
          ? `選択中の駒を${label}の持ち駒に入れる`
          : `${label}の持ち駒 ${pieceTypeToStringForBoard(type)}${count > 1 ? ` ${count}枚` : ""}を選択`
      );
      item.addEventListener("click", (event) => {
        event.stopPropagation();
        handleHandPieceClick(type, color);
      });
    }

    const koma = element(
      "span",
      "hand-piece-koma",
      pieceTypeToStringForBoard(type)
    );
    item.appendChild(koma);

    if (count > 1) {
      item.appendChild(
        element("span", "hand-piece-count tabular-nums", `×${count}`)
      );
    }

    piecesContainer.appendChild(item);
  }

  if (!hasPieces) {
    piecesContainer.appendChild(
      element("span", "analysis-hand-empty", "なし")
    );
  }

  wrapper.appendChild(piecesContainer);
  targetContainer.replaceChildren(wrapper);
}

function getCurrentMoveHighlights() {
  if (isFreeMode()) {
    return state.freeLastMove
      ? {
          to: state.freeLastMove.to,
          from: state.freeLastMove.from,
          isDrop: state.freeLastMove.isDrop,
        }
      : null;
  }

  if (state.branch && state.branch.cursor > 0) {
    const branchMove = state.branch.moves[state.branch.cursor - 1];
    if (!branchMove) return null;
    return {
      to: branchMove.to,
      from: branchMove.from,
      isDrop: branchMove.isDrop,
    };
  }

  if (!state.record || state.record.current.ply === 0) {
    return null;
  }

  const move = state.record.current.move;
  if (!move || !(move.to instanceof Square)) {
    return null;
  }

  const to = { file: move.to.file, rank: move.to.rank };
  const from =
    move.from instanceof Square
      ? { file: move.from.file, rank: move.from.rank }
      : null;

  return {
    to,
    from,
    isDrop: from === null,
  };
}

function renderEmptyBoardGrid() {
  renderBoardCoordinates();
  board.classList.toggle("flipped", state.boardFlipped);

  const fragment = document.createDocumentFragment();
  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      const square = element("div", "analysis-square");
      square.setAttribute("role", "gridcell");

      if (HOSHI_SQUARE_KEYS.has(`${row},${col}`)) {
        const hoshi = element("span", "board-hoshi");
        hoshi.setAttribute("aria-hidden", "true");
        square.appendChild(hoshi);
      }

      fragment.appendChild(square);
    }
  }

  board.replaceChildren(fragment);
  boardEmptyOverlay.hidden = false;

  const topColor = state.boardFlipped ? Color.BLACK : Color.WHITE;
  const bottomColor = state.boardFlipped ? Color.WHITE : Color.BLACK;
  renderHand(
    topColor,
    handTopContainer,
    topColor === Color.BLACK ? "先手" : "後手",
    { isOpponent: true }
  );
  renderHand(
    bottomColor,
    handBottomContainer,
    bottomColor === Color.BLACK ? "先手" : "後手",
    { isOpponent: false }
  );
}

function renderBoard() {
  const position = getActivePosition();
  if (!position) {
    renderEmptyBoardGrid();
    return;
  }

  renderBoardCoordinates();
  board.classList.toggle("flipped", state.boardFlipped);
  boardEmptyOverlay.hidden = true;

  const canInteract = isBoardInteractive();
  const highlights = getCurrentMoveHighlights();
  const legalTargetMap = new Map(
    state.legalTargets.map((item) => [`${item.file},${item.rank}`, item])
  );
  const fragment = document.createDocumentFragment();

  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      const file = 9 - col;
      const rank = row + 1;
      const piece = position.board.at(new Square(file, rank));
      const square = element(canInteract ? "button" : "div", "analysis-square");
      if (canInteract) {
        square.type = "button";
      }

      const isLastTo =
        Boolean(highlights?.to) &&
        highlights.to.file === file &&
        highlights.to.rank === rank;

      const isLastFrom =
        Boolean(highlights?.from) &&
        highlights.from.file === file &&
        highlights.from.rank === rank;

      const isSelected =
        state.selection?.kind === "board" &&
        state.selection.file === file &&
        state.selection.rank === rank;

      const legalTarget = legalTargetMap.get(`${file},${rank}`) || null;
      const isFreeModeActive = isFreeMode() && canInteract;
      const isOwnPiece =
        canInteract &&
        Boolean(piece) &&
        (isFreeModeActive || piece.color === position.color);
      const isFreeMoveTarget =
        isFreeModeActive &&
        Boolean(state.selection) &&
        !isSelected &&
        (state.selection.kind === "hand"
          ? !piece
          : !piece || piece.color !== state.selection.color);

      if (isLastTo) {
        square.classList.add("last-move-to");
        if (highlights.isDrop) {
          square.classList.add("last-move-drop");
        }
      }
      if (isLastFrom) {
        square.classList.add("last-move-from");
      }
      if (isSelected) {
        square.classList.add("is-selected");
      }
      if (legalTarget) {
        square.classList.add(
          legalTarget.isCapture ? "is-legal-capture" : "is-legal-target"
        );
      }
      if (isOwnPiece || legalTarget || isFreeMoveTarget) {
        square.classList.add("is-selectable");
      }

      square.setAttribute("role", "gridcell");

      const labelParts = [`${file}筋${rank}段`];
      if (piece) {
        labelParts.push(
          `${piece.color === Color.BLACK ? "先手" : "後手"}の${pieceTypeToStringForBoard(piece.type)}`
        );
      } else {
        labelParts.push("空き");
      }
      if (isSelected) {
        labelParts.push("選択中");
      } else if (legalTarget) {
        labelParts.push(legalTarget.isCapture ? "駒を取れる移動先" : "移動可能");
      } else if (isLastTo) {
        labelParts.push("直前の移動先");
      } else if (isLastFrom) {
        labelParts.push("直前の移動元");
      }
      square.setAttribute("aria-label", labelParts.join(" "));

      if (canInteract) {
        square.addEventListener("click", () => handleSquareClick(file, rank));
      }

      if (HOSHI_SQUARE_KEYS.has(`${row},${col}`)) {
        const hoshi = element("span", "board-hoshi");
        hoshi.setAttribute("aria-hidden", "true");
        square.appendChild(hoshi);
      }

      if (isLastFrom && !piece && !legalTarget) {
        const fromMarker = element("span", "last-from-marker");
        fromMarker.setAttribute("aria-hidden", "true");
        square.appendChild(fromMarker);
      }

      if (legalTarget && !piece) {
        const dot = element("span", "legal-move-dot");
        dot.setAttribute("aria-hidden", "true");
        square.appendChild(dot);
      }

      if (piece) {
        const pieceWrap = element(
          "span",
          `piece-wrap${piece.color === Color.WHITE ? " gote" : ""}`
        );
        const pieceElement = element(
          "span",
          `piece${PROMOTED_PIECE_TYPES.has(piece.type) ? " is-promoted" : ""}`,
          pieceTypeToStringForBoard(piece.type)
        );
        pieceWrap.appendChild(pieceElement);
        square.appendChild(pieceWrap);
      }

      fragment.appendChild(square);
    }
  }

  board.replaceChildren(fragment);

  const topColor = state.boardFlipped ? Color.BLACK : Color.WHITE;
  const bottomColor = state.boardFlipped ? Color.WHITE : Color.BLACK;
  renderHand(
    topColor,
    handTopContainer,
    topColor === Color.BLACK ? "先手" : "後手",
    { isOpponent: true }
  );
  renderHand(
    bottomColor,
    handBottomContainer,
    bottomColor === Color.BLACK ? "先手" : "後手",
    { isOpponent: false }
  );
}

function updateMoveSelection() {
  if (!state.record) return;

  const currentPly = state.record.current.ply;

  // 指し手一覧の選択状態を更新
  for (const button of moveList.querySelectorAll(
    ".analysis-move-button"
  )) {
    const selected = Number(button.dataset.ply) === currentPly;

    button.classList.toggle("is-current", selected);

    if (selected) {
      button.setAttribute("aria-current", "step");
    } else {
      button.removeAttribute("aria-current");
    }
  }

  // 解析結果表の選択状態を更新
  for (const row of analysisProgress.querySelectorAll(
    ".analysis-results-row"
  )) {
    const selected = Number(row.dataset.ply) === currentPly;

    row.classList.toggle("is-current", selected);

    if (selected) {
      row.setAttribute("aria-current", "step");
    } else {
      row.removeAttribute("aria-current");
    }
  }
}

function renderPosition() {
  const activePosition = getActivePosition();
  const turn =
    activePosition.color === Color.BLACK ? "先手" : "後手";

  renderBoard();

  if (isFreeMode()) {
    meta.textContent = "平手（自由操作） · 棋譜未読込";
    positionStatus.textContent = state.freeLastMove?.label
      ? `自由盤面 · ${state.freeLastMove.label} · 手番：${turn}`
      : `平手（自由操作） · 手番：${turn}`;
    updateNavigation();
    updateControlStates();
    return;
  }

  if (state.branch) {
    const branch = state.branch;
    const sourceText = branch.sourceLabel || "一時分岐";
    if (branch.isFreeBase) {
      if (branch.cursor === 0) {
        positionStatus.textContent =
          `${sourceText}（元の盤面） · 手番：${turn}`;
      } else {
        const lastMove = branch.moves[branch.cursor - 1];
        positionStatus.textContent =
          `${sourceText} +${branch.cursor}手 · ${lastMove.displayText} · 次の手番：${turn}`;
      }
    } else if (branch.cursor === 0) {
      positionStatus.textContent =
        branch.basePly === 0
          ? `一時分岐（基準：開始局面） · 手番：${turn}`
          : `一時分岐（基準：${branch.basePly}手目） · 次の手番：${turn}`;
    } else {
      const lastMove = branch.moves[branch.cursor - 1];
      positionStatus.textContent =
        `一時分岐 +${branch.cursor}手（${lastMove.ply}手目相当） · ${lastMove.displayText} · 次の手番：${turn}`;
    }
  } else {
    const current = state.record.current;
    positionStatus.textContent =
      current.ply === 0
        ? `開始局面 · 手番：${turn}`
        : `${current.ply}手目 · ${current.displayText} · 次の手番：${turn}`;
  }

  updateNavigation();
  updateMoveSelection();
  updateControlStates();
  updateStudyPvSelection();
  if (state.record) {
    evaluationChart?.setCurrentPly(
      state.branch ? state.branch.basePly : state.record.current.ply
    );
  }
}

function renderMoveList() {
  const fragment = document.createDocumentFragment();
  moveCountLabel.textContent = `${state.moveNodes.length}手`;

  for (const node of state.moveNodes) {
    const button = element(
      "button",
      "analysis-move-button"
    );

    button.type = "button";
    button.dataset.ply = String(node.ply);

    const number = element(
      "span",
      "analysis-move-number tabular-nums",
      `${node.ply}.`
    );

    const move = element(
      "span",
      "analysis-move-text",
      node.displayText
    );

    button.append(number, move);

    button.addEventListener("click", () => {
      exitBranchToMain({ targetPly: node.ply });

      button.scrollIntoView({
        block: "nearest",
        behavior: "auto",
      });
    });

    fragment.appendChild(button);
  }

  if (state.moveNodes.length === 0) {
    fragment.appendChild(
      element(
        "div",
        "analysis-placeholder",
        "指し手がありません。"
      )
    );
  }

  moveList.replaceChildren(fragment);
  updateMoveSelection();
}

function renderLoadedRecord() {
  const record = state.record;

  const blackName =
    getBlackPlayerName(record.metadata) || "先手";

  const whiteName =
    getWhitePlayerName(record.metadata) || "後手";

  meta.textContent =
    `▲${blackName} 対 △${whiteName} · 全${record.length}手`;

  renderBoard();
  renderMoveList();
  renderPosition();
}

function loadKifu() {
  const text = input.value;

  if (!text.trim()) {
    showNotice(
      "棋譜テキストを貼り付けてください。",
      "error"
    );
    return;
  }

  if (text.length > MAX_KIF_CHARACTERS) {
    showNotice(
      `棋譜が長すぎます。${MAX_KIF_CHARACTERS.toLocaleString()}文字以内にしてください。`,
      "error"
    );
    return;
  }

  loadButton.disabled = true;
  showNotice("棋譜を読み込んでいます...");

  // Safariの画面更新を先に反映してから解析する。
  requestAnimationFrame(() => {
    try {
      const imported = importKIF(text);

      if (imported instanceof Error) {
        throw imported;
      }

      imported.goto(0);
      imported.resetAllBranchSelection();

      const nodes = imported.moves.filter(
        (node) => node.ply > 0
      );

      if (nodes.length > MAX_MOVE_COUNT) {
        throw new Error(
          `この画面では${MAX_MOVE_COUNT.toLocaleString()}手までの棋譜に対応しています。`
        );
      }

      state.record = imported;
      state.moveNodes = nodes;
      state.loadedKifuText = text;
      state.branch = null;
      state.studyResult = null;
      clearSelection();
      renderStudyResult();
      studyStatus.textContent =
        "検討したい局面を表示し、「この局面を検討」を押してください。";
      state.analysisResults = [];
      renderAnalysisResults();

      renderLoadedRecord();
      setKifuInputCollapsed(true);

      showNotice(
        `棋譜を読み込みました（全${imported.length}手）。盤上の駒や持ち駒を動かして分岐検討したり、「この局面を検討」で10手先まで調べられます。`,
        "success"
      );
    } catch (error) {
      console.error("KIF読み込みエラー:", error);

      showNotice(
        `棋譜を読み込めませんでした。${error?.message || "KIF形式を確認してください。"}`,
        "error"
      );
    } finally {
      loadButton.disabled = false;
    }
  });
}

// 入力欄折りたたみ・サンプル読込・盤面反転
toggleInputButton.addEventListener("click", () => {
  setKifuInputCollapsed(!state.kifuInputCollapsed);
});

sampleButton.addEventListener("click", () => {
  if (state.analysisRunning) return;
  input.value = SAMPLE_KIF_TEXT;
  loadKifu();
});

flipBoardButton.addEventListener("click", () => {
  state.boardFlipped = !state.boardFlipped;
  flipBoardButton.setAttribute("aria-pressed", String(state.boardFlipped));
  flipBoardButton.classList.toggle("is-active", state.boardFlipped);
  renderBoard();
});

promoteConfirmButton.addEventListener("click", () => {
  resolvePendingPromotion(true);
});

promoteDeclineButton.addEventListener("click", () => {
  resolvePendingPromotion(false);
});

promoteCancelButton.addEventListener("click", () => {
  clearSelection({ rerender: true });
});

branchUndoButton.addEventListener("click", undoBranchMove);
branchReturnButton.addEventListener("click", () => exitBranchToMain());
freeResetButton.addEventListener("click", freeResetToHirate);

for (const container of [handTopContainer, handBottomContainer]) {
  container.addEventListener("click", () => {
    if (!canDropSelectedBoardPieceToHand()) return;
    const targetColor = container.dataset.handColor;
    if (targetColor === Color.BLACK || targetColor === Color.WHITE) {
      freeSendSelectedToHand(targetColor);
    }
  });
}

function stepActivePosition(action) {
  if (!state.record && !state.branch) return;
  clearSelection();

  if (state.branch) {
    const maxCursor = state.branch.moves.length;
    if (action === "first") {
      state.branch.cursor = 0;
    } else if (action === "back") {
      state.branch.cursor = Math.max(0, state.branch.cursor - 1);
    } else if (action === "forward") {
      state.branch.cursor = Math.min(maxCursor, state.branch.cursor + 1);
    } else if (action === "last") {
      state.branch.cursor = maxCursor;
    }
    state.branch.record.goto(state.branch.cursor);
    renderPosition();
    return;
  }

  if (action === "first") {
    state.record.goto(0);
  } else if (action === "back") {
    state.record.goBack();
  } else if (action === "forward") {
    state.record.goForward();
  } else if (action === "last") {
    state.record.goto(state.record.length);
  }
  renderPosition();
}

// 前後の移動
firstButton.addEventListener("click", () => stepActivePosition("first"));
backButton.addEventListener("click", () => stepActivePosition("back"));
forwardButton.addEventListener("click", () => stepActivePosition("forward"));
lastButton.addEventListener("click", () => stepActivePosition("last"));

// キーボードによる局面移動
document.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;

  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.tagName === "TEXTAREA" ||
      target.tagName === "INPUT" ||
      target.tagName === "SELECT" ||
      target.isContentEditable)
  ) {
    return;
  }

  if (event.key === "Escape") {
    if (state.pendingPromotion || state.selection) {
      event.preventDefault();
      clearSelection({ rerender: true });
    }
    return;
  }

  if (!state.record && !state.branch) return;

  if (event.key === "ArrowLeft") {
    event.preventDefault();
    stepActivePosition("back");
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    stepActivePosition("forward");
  } else if (event.key === "Home") {
    event.preventDefault();
    stepActivePosition("first");
  } else if (event.key === "End") {
    event.preventDefault();
    stepActivePosition("last");
  }
});

// 棋譜読み込み
loadButton.addEventListener("click", loadKifu);

engineSelect.addEventListener("change", () => {
  if (state.analysisRunning || state.studyRunning) {
    engineSelect.value = getEngineId();
    return;
  }

  const previousEngineId = getEngineId();
  const nextEngineId = engineSelect.value;

  if (!Object.hasOwn(ENGINE_CONFIGS, nextEngineId)) {
    engineSelect.value = previousEngineId;
    return;
  }

  if (nextEngineId === previousEngineId) return;

  try {
    localStorage.setItem(ENGINE_STORAGE_KEY, nextEngineId);
  } catch (error) {
    engineSelect.value = previousEngineId;
    engineStatus.textContent =
      `エンジン設定を保存できませんでした：${error?.message || String(error)}`;
    return;
  }

  disposeAllEngines();
  clearSharedEngineCaches();

  engineStatus.textContent =
    `使用するエンジンを「${ENGINE_CONFIGS[nextEngineId].label}」に切り替えました。`;
  studyStatus.textContent =
    `使用するエンジンを「${ENGINE_CONFIGS[nextEngineId].label}」に切り替えました。「この局面を検討」で再検討できます。`;
});

// 入力のクリア
clearButton.addEventListener("click", () => {
  if (state.analysisRunning || state.studyRunning) return;

  input.value = "";

  state.record = null;
  state.moveNodes = [];
  state.loadedKifuText = "";
  state.analysisResults = [];
  state.analysisCancelled = false;
  state.branch = null;
  state.freePosition = Position.newBySFEN(InitialPositionSFEN.STANDARD);
  state.freeLastMove = null;
  state.studyResult = null;
  clearSelection();

  meta.textContent = "平手（自由操作） · 棋譜未読込";
  moveCountLabel.textContent = "0手";

  moveList.replaceChildren(
    element(
      "div",
      "analysis-placeholder",
      "棋譜を読み込むと指し手が表示されます。"
    )
  );

  studyStatus.textContent =
    "現在の盤面（平手・自由操作や棋譜の局面）を「この局面を検討」で10手先まで調べられます。";
  renderStudyResult();

  analysisProgress.replaceChildren(
    element(
      "div",
      "analysis-placeholder",
      "解析を実行すると形勢グラフと各局面の評価値がここに表示されます。"
    )
  );

  setKifuInputCollapsed(false);
  renderPosition();

  disposeAllEngines();
  clearSharedEngineCaches();

  showNotice("入力をクリアし、平手の自由操作盤面に戻しました。");
});

renderPosition();

function normalizeInfoToSentePerspective(info, sentePerspectiveSign) {
  if (!info?.score || !Number.isFinite(info.score.value)) {
    return info;
  }

  return {
    ...info,
    score: {
      ...info.score,
      value: info.score.value * sentePerspectiveSign,
    },
  };
}

function formatEvaluation(info) {
  if (!info?.score || !Number.isFinite(info.score.value)) {
    return "評価値：取得できませんでした";
  }

  const { type, value } = info.score;

  if (type === "mate") {
    if (value === 0) {
      return "詰み判定（手数0）";
    }

    const winner = value > 0 ? "先手" : "後手";
    const mateMoves = Math.abs(value);

    return `${winner}勝ち（${mateMoves}手詰み）`;
  }

  const displayValue = value > 0 ? `+${value}` : String(value);

  let advantage;

  if (value >= 1500) {
    advantage = "先手勝勢";
  } else if (value >= 800) {
    advantage = "先手優勢";
  } else if (value >= 300) {
    advantage = "先手有利";
  } else if (value <= -1500) {
    advantage = "後手勝勢";
  } else if (value <= -800) {
    advantage = "後手優勢";
  } else if (value <= -300) {
    advantage = "後手有利";
  } else {
    advantage = "互角";
  }

  return `評価値：${displayValue}cp（${advantage}）`;
}

function getMoveJudgment(result, resultsByPly) {
  if (result.ply === 0) return "—";

  const previousResult = resultsByPly.get(result.ply - 1);

  if (!previousResult) return "—";

  const beforeSenteWinRate = getSenteWinRate(previousResult.info);
  const afterSenteWinRate = getSenteWinRate(result.info);

  if (
    beforeSenteWinRate === null ||
    afterSenteWinRate === null
  ) {
    return "—";
  }

  const moverSign = previousResult.sentePerspectiveSign;

  const beforeMoverWinRate =
    moverSign === 1
      ? beforeSenteWinRate
      : 100 - beforeSenteWinRate;

  const afterMoverWinRate =
    moverSign === 1
      ? afterSenteWinRate
      : 100 - afterSenteWinRate;

  const winRateDrop = beforeMoverWinRate - afterMoverWinRate;

  if (winRateDrop >= 10) return "悪手";
  if (winRateDrop >= 5) return "疑問手";

  return "—";
}

const SPECIAL_BEST_MOVE_LABELS = Object.freeze({
  resign: "投了",
  win: "入玉宣言",
  draw: "引き分け",
  rep_draw: "千日手",
  timeout: "時間切れ",
  break: "中断",
  "0000": "候補手なし",
});

function formatBestMove(sfen, bestmove) {
  if (!bestmove) {
    return "取得できませんでした";
  }

  if (Object.hasOwn(SPECIAL_BEST_MOVE_LABELS, bestmove)) {
    return SPECIAL_BEST_MOVE_LABELS[bestmove];
  }

  const record = Record.newByUSI(
    `sfen ${sfen} moves ${bestmove}`
  );

  if (record instanceof Error || record.current.ply === 0) {
    return bestmove;
  }

  return record.current.displayText || bestmove;
}

function formatPlayedMove(move) {
  if (!move || move === "開始局面") {
    return "—";
  }

  return move;
}

function collectAnalysisPositions() {
  const record = state.record;
  const originalPly = record.current.ply;
  const positions = [];

  try {
    for (let ply = 0; ply <= record.length; ply++) {
      record.goto(ply);

      positions.push({
        ply,
        sfen: record.position.sfen,
        move: ply === 0
          ? "開始局面"
          : record.current.displayText,
        sentePerspectiveSign:
          record.position.color === Color.BLACK ? 1 : -1,
      });
    }
  } finally {
    record.goto(originalPly);
    renderPosition();
  }

  return positions;
}

function renderAnalysisResults() {
  evaluationChart = null;

  const fragment = document.createDocumentFragment();

  const list = element("div", "analysis-results-list");
  const header = element("div", "analysis-results-header");

  for (const label of [
    "手数",
    "指し手",
    "判定",
    "推奨手",
    "評価値",
    "深さ",
  ]) {
    header.appendChild(element("span", "", label));
  }

  list.appendChild(header);

  const resultsByPly = new Map(
    state.analysisResults.map((result) => [result.ply, result])
  );

  for (const result of state.analysisResults) {
    const row = element("button", "analysis-results-row");

    row.type = "button";
    row.dataset.ply = String(result.ply);

    const previousResult = resultsByPly.get(result.ply - 1);

    const ply = element(
      "span",
      "analysis-result-ply tabular-nums",
      result.ply === 0 ? "開始" : `${result.ply}手目`
    );

    const move = element(
      "span",
      "analysis-result-move",
      formatPlayedMove(result.move)
    );

    const judgmentText = getMoveJudgment(result, resultsByPly);
    const judgment = element(
      "span",
      `analysis-result-judgment${
        judgmentText === "悪手"
          ? " is-blunder"
          : judgmentText === "疑問手"
            ? " is-question"
            : ""
      }`,
      judgmentText
    );

    const bestMove = element(
      "span",
      "analysis-result-bestmove",
      previousResult
        ? formatBestMove(
            previousResult.sfen,
            previousResult.bestmove
          )
        : "—"
    );

    const evaluation = element(
      "span",
      "analysis-result-evaluation tabular-nums",
      formatEvaluation(result.info).replace(/^評価値：/, "")
    );

    const depth = element(
      "span",
      "analysis-result-depth tabular-nums",
      result.info?.depth ?? "—"
    );

    row.append(ply, move, judgment, bestMove, evaluation, depth);

    row.setAttribute(
      "aria-label",
      `${result.ply === 0 ? "開始局面" : `${result.ply}手目`}、指し手 ${move.textContent}、判定 ${judgment.textContent}、推奨手 ${bestMove.textContent}、評価値 ${evaluation.textContent}、探索深さ ${depth.textContent}`
    );

    row.addEventListener("click", () => {
      if (!state.record) return;

      exitBranchToMain({ targetPly: result.ply });

      row.scrollIntoView({
        block: "nearest",
        behavior: "auto",
      });
    });

    list.appendChild(row);
  }

  if (state.analysisResults.length === 0) {
    fragment.appendChild(
      element(
        "div",
        "analysis-placeholder",
        "解析を実行すると形勢グラフと各局面の評価値がここに表示されます。"
      )
    );
  } else {
    const chart = createEvaluationChart({
      results: state.analysisResults,
      resultsByPly,
      getMoveJudgment,
      showMarkers: state.showChartMarkers,
      onToggleMarkers: (visible) => {
        state.showChartMarkers = Boolean(visible);
      },
      onSelectPly: (ply) => {
        if (!state.record) return;

        exitBranchToMain({ targetPly: ply });
      },
    });

    evaluationChart = chart;
    chart.setCurrentPly(state.record?.current.ply ?? 0);

    fragment.append(chart, list);
  }

  analysisProgress.replaceChildren(fragment);
  updateMoveSelection();
}

/**
 * 1局面分の解析本体（探索 → 評価値なしなら再解析 → 先手視点へ正規化）。
 * 1台実行・2台並列実行の両方で共通使用します。
 */
async function analyzeSinglePosition(
  engine,
  position,
  thinkSeconds,
  { isCancelled }
) {
  const positionCommand = `position sfen ${position.sfen}`;

  let result = await engine.analyze(
    positionCommand,
    thinkSeconds
  );

  if (result.cancelled || isCancelled()) {
    return { cancelled: true };
  }

  // 評価値がなく、通常の推奨手が取得できている場合だけ再解析する
  const hasNormalBestMove =
    typeof result.bestmove === "string" &&
    !["0000", "draw", "rep_draw", "timeout", "break"].includes(
      result.bestmove
    );

  if (!result.info?.score && hasNormalBestMove) {
    const retryResult = await engine.analyze(
      positionCommand,
      thinkSeconds
    );

    if (retryResult.cancelled || isCancelled()) {
      return { cancelled: true };
    }

    // 再解析で取得できた情報を優先する。
    // 取得できなかった情報は最初の結果を維持する。
    result = {
      ...result,
      bestmove: retryResult.bestmove ?? result.bestmove,
      info: retryResult.info?.score
        ? retryResult.info
        : result.info,
    };
  }

  return {
    cancelled: false,
    result: {
      ply: position.ply,
      move: position.move,
      sentePerspectiveSign: position.sentePerspectiveSign,
      sfen: position.sfen,
      bestmove: result.bestmove,
      info: normalizeInfoToSentePerspective(
        result.info,
        position.sentePerspectiveSign
      ),
    },
  };
}

function formatActiveStatus(
  decision,
  { completedCount, totalCount, readyCount, failedCount }
) {
  const progressSuffix = `（完了 ${completedCount} / ${totalCount}局面）`;

  if (decision.workerCount === 2) {
    if (failedCount > 0) {
      return `2台目が停止したため1台で解析を継続中${progressSuffix}`;
    }

    if (readyCount === 0) {
      return `2台で並列解析を準備中（論理コア数：${decision.hardwareConcurrency} / 必要数：${decision.requiredCores}）`;
    }

    if (readyCount === 1) {
      return `2台で並列解析中（1台稼働・2台目準備中）${progressSuffix}`;
    }

    return `2台で並列解析中${progressSuffix}`;
  }

  if (decision.reason === "low-cores") {
    return `論理コア数が少ないため1台で解析中（論理コア数：${decision.hardwareConcurrency} / 並列必要数：${decision.requiredCores}）${progressSuffix}`;
  }

  if (decision.reason === "unavailable") {
    return `論理コア数を取得できないため1台で解析中${progressSuffix}`;
  }

  if (decision.reason === "single-position") {
    return `対象局面が1局面のため1台で解析中${progressSuffix}`;
  }

  return `1台で解析中${progressSuffix}`;
}

function formatCompletedStatus(decision, summary) {
  if (summary.cancelled) {
    return `解析を停止しました（完了 ${summary.completedCount} / ${summary.totalCount}局面）。`;
  }

  if (decision.workerCount === 2) {
    if (summary.failedWorkers > 0) {
      return `解析完了（1台で継続完走）：${summary.completedCount}局面`;
    }

    return `解析完了（2台並列）：${summary.completedCount}局面`;
  }

  if (decision.reason === "low-cores") {
    return `解析完了（論理コア数が少ないため1台で解析）：${summary.completedCount}局面`;
  }

  if (decision.reason === "unavailable") {
    return `解析完了（論理コア数取得不可のため1台で解析）：${summary.completedCount}局面`;
  }

  return `解析完了：${summary.completedCount}局面`;
}

async function startAnalysis() {
  if (!state.record || state.analysisRunning || state.studyRunning || state.branch) return;

  clearSelection();
  state.analysisRunning = true;
  state.analysisCancelled = false;
  state.analysisResults = [];

  updateControlStates();
  renderBoard();

  let rafId = null;
  let latestProgressText = "";
  let dirtyRender = false;

  const flushRender = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (!dirtyRender) return;
    dirtyRender = false;

    renderAnalysisResults();

    if (latestProgressText) {
      analysisProgress.insertBefore(
        element("div", "analysis-progress-banner tabular-nums", latestProgressText),
        analysisProgress.firstChild
      );
    }
  };

  const scheduleRender = () => {
    dirtyRender = true;

    if (rafId !== null) return;

    rafId = requestAnimationFrame(() => {
      rafId = null;
      flushRender();
    });
  };

  const positions = collectAnalysisPositions();
  const thinkSeconds = Number(thinkTimeSelect.value);
  const engineId = getEngineId();
  const engineConfig = ENGINE_CONFIGS[engineId];

  const decision = determineWorkerCount({
    threads: engineConfig.threads,
    positionCount: positions.length,
  });

  const session = {
    positions,
    thinkSeconds,
    engineId,
    decision,
    resultsByPly: new Map(),
    pausedForBackground: false,
    interruptedByBackground: false,
    userCancelled: false,
    visibilityWaiters: new Set(),
    wakeVisibilityWaiters() {
      for (const resolve of this.visibilityWaiters) {
        resolve();
      }
      this.visibilityWaiters.clear();
    },
    waitUntilVisibleOrCancelled() {
      if (this.userCancelled || document.visibilityState !== "hidden") {
        return Promise.resolve();
      }

      return new Promise((resolve) => {
        this.visibilityWaiters.add(resolve);
      });
    },
  };

  activeAnalysisSession = session;

  const mergeResults = (results) => {
    if (!Array.isArray(results)) return;
    for (const item of results) {
      if (item && Number.isInteger(item.ply)) {
        session.resultsByPly.set(item.ply, item);
      }
    }
  };

  const getSortedSessionResults = () =>
    Array.from(session.resultsByPly.values()).sort((a, b) => a.ply - b.ply);

  try {
    let totalFailedWorkers = 0;
    let finalSummary = null;

    analysisProgress.replaceChildren(
      element(
        "div",
        "analysis-progress-banner tabular-nums",
        `進捗：0 / ${positions.length} 局面`
      )
    );
    await pendingDisposePromise;

    while (!session.userCancelled) {
      const remainingPositions = positions.filter(
        (pos) => !session.resultsByPly.has(pos.ply)
      );

      if (remainingPositions.length === 0) {
        finalSummary = {
          completedCount: session.resultsByPly.size,
          totalCount: positions.length,
          failedWorkers: totalFailedWorkers,
          cancelled: false,
        };
        break;
      }

      if (document.visibilityState === "hidden") {
        session.pausedForBackground = true;
        engineStatus.textContent =
          `バックグラウンド移行のため解析を一時停止しています（完了 ${session.resultsByPly.size} / ${positions.length}局面 · 画面に戻ると再開します）。`;
        await session.waitUntilVisibleOrCancelled();
        session.pausedForBackground = false;
        if (session.userCancelled) break;
      }

      const runDecision = determineWorkerCount({
        threads: engineConfig.threads,
        positionCount: remainingPositions.length,
      });

      let completedCount = session.resultsByPly.size;
      const readyWorkers = new Set();
      const failedWorkers = new Set();

      const refreshStatusLine = () => {
        if (session.userCancelled || session.pausedForBackground) return;

        engineStatus.textContent = formatActiveStatus(runDecision, {
          completedCount,
          totalCount: positions.length,
          readyCount: readyWorkers.size,
          failedCount: failedWorkers.size,
        });
      };

      session.interruptedByBackground = false;
      refreshStatusLine();

      const scheduler = new AnalysisScheduler({
        positions: remainingPositions,
        workerCount: runDecision.workerCount,
        createWorker: (workerIndex) =>
          getOrCreateEngine(workerIndex, engineId),
        analyzePosition: (engine, position, context) =>
          analyzeSinglePosition(engine, position, thinkSeconds, context),
        disposeWorker: (engine, workerIndex) => {
          if (enginePool[workerIndex] === engine) {
            disposeEngineAt(workerIndex);
          } else if (engine && typeof engine.dispose === "function") {
            engine.dispose();
          }
        },
        onWorkerEvent: (event) => {
          if (event.type === "worker-ready") {
            readyWorkers.add(event.workerIndex);
          } else if (event.type === "worker-failed") {
            readyWorkers.delete(event.workerIndex);
            failedWorkers.add(event.workerIndex);
          }

          refreshStatusLine();
        },
        onProgress: ({ results }) => {
          mergeResults(results);
          completedCount = session.resultsByPly.size;
          state.analysisResults = getSortedSessionResults();
          latestProgressText =
            `進捗：${completedCount} / ${positions.length} 局面`;

          refreshStatusLine();
          scheduleRender();
        },
      });

      activeScheduler = scheduler;

      let summary = null;
      try {
        summary = await scheduler.run();
      } catch (runError) {
        activeScheduler = null;

        const interruptedByBg =
          !session.userCancelled &&
          !isOutOfMemoryError(runError) &&
          (session.interruptedByBackground ||
            session.pausedForBackground ||
            document.visibilityState === "hidden");

        if (!interruptedByBg) {
          throw runError;
        }

        session.interruptedByBackground = false;
        await disposeAllEngines();
        clearSharedEngineCaches();

        if (document.visibilityState === "hidden") {
          session.pausedForBackground = true;
          engineStatus.textContent =
            `バックグラウンド移行のため解析を一時停止しています（完了 ${session.resultsByPly.size} / ${positions.length}局面 · 画面に戻ると再開します）。`;
          await session.waitUntilVisibleOrCancelled();
          session.pausedForBackground = false;
        } else {
          engineStatus.textContent =
            `画面に復帰したため解析を再開しています（完了 ${session.resultsByPly.size} / ${positions.length}局面）...`;
          await new Promise((resolve) => window.setTimeout(resolve, 350));
        }
        continue;
      }

      activeScheduler = null;
      mergeResults(summary.results);
      state.analysisResults = getSortedSessionResults();
      totalFailedWorkers += summary.failedWorkers || 0;

      if (session.userCancelled) {
        finalSummary = {
          completedCount: session.resultsByPly.size,
          totalCount: positions.length,
          failedWorkers: totalFailedWorkers,
          cancelled: true,
        };
        break;
      }

      if (session.interruptedByBackground || session.pausedForBackground) {
        session.interruptedByBackground = false;
        await disposeAllEngines();
        clearSharedEngineCaches();

        if (document.visibilityState === "hidden") {
          session.pausedForBackground = true;
          engineStatus.textContent =
            `バックグラウンド移行のため解析を一時停止しています（完了 ${session.resultsByPly.size} / ${positions.length}局面 · 画面に戻ると再開します）。`;
          await session.waitUntilVisibleOrCancelled();
          session.pausedForBackground = false;
        } else {
          engineStatus.textContent =
            `画面に復帰したため解析を再開しています（完了 ${session.resultsByPly.size} / ${positions.length}局面）...`;
          await new Promise((resolve) => window.setTimeout(resolve, 350));
        }
        continue;
      }

      finalSummary = {
        completedCount: session.resultsByPly.size,
        totalCount: positions.length,
        failedWorkers: totalFailedWorkers,
        cancelled: summary.cancelled,
      };
      break;
    }

    if (!finalSummary) {
      finalSummary = {
        completedCount: session.resultsByPly.size,
        totalCount: positions.length,
        failedWorkers: totalFailedWorkers,
        cancelled: session.userCancelled,
      };
    }

    state.analysisResults = getSortedSessionResults();
    latestProgressText =
      `進捗：${finalSummary.completedCount} / ${finalSummary.totalCount} 局面`;

    if (state.analysisResults.length > 0) {
      dirtyRender = true;
    }

    flushRender();
    engineStatus.textContent = formatCompletedStatus(decision, finalSummary);
  } catch (error) {
    flushRender();
    console.error("棋譜解析エラー:", error);

    if (isOutOfMemoryError(error)) {
      disposeAllEngines();
      clearSharedEngineCaches();
      engineStatus.textContent =
        "解析エラー：メモリ不足（out of memory）が発生しました。他のタブを閉じるか、軽量な「水匠」へ切り替えてお試しください。";
    } else {
      engineStatus.textContent =
        `解析エラー：${error?.message || String(error)}`;
    }
  } finally {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (activeAnalysisSession === session) {
      activeAnalysisSession = null;
    }
    activeScheduler = null;
    state.analysisRunning = false;
    updateControlStates();
    if (state.record) {
      renderBoard();
    }
  }
}

function formatCompactEval(info) {
  if (!info?.score || !Number.isFinite(info.score.value)) {
    return "";
  }
  const { type, value } = info.score;
  if (type === "mate") {
    if (value === 0) return "詰み";
    const winner = value > 0 ? "先手" : "後手";
    return `${winner}${Math.abs(value)}手詰`;
  }
  return value > 0 ? `+${value}` : String(value);
}

function getSenteSignForSfen(sfen) {
  const pos = Position.newBySFEN(sfen);
  if (!pos) return 1;
  return pos.color === Color.BLACK ? 1 : -1;
}

function applySingleUsiMove(sfen, rawToken) {
  const token = String(rawToken || "").trim();
  if (!token || Object.hasOwn(SPECIAL_BEST_MOVE_LABELS, token)) {
    return null;
  }

  const tempRecord = Record.newByUSI(`sfen ${sfen}`);
  if (tempRecord instanceof Error) return null;

  const move = tempRecord.position.createMoveByUSI(token);
  if (!move || !tempRecord.position.isValidMove(move)) return null;
  if (!tempRecord.append(move)) return null;

  return {
    usi: token,
    displayText: tempRecord.current.displayText || token,
    sfen: tempRecord.position.sfen,
    color: tempRecord.position.color,
  };
}

let studySequenceCounter = 0;

function renderStudyResult() {
  const result = state.studyResult;
  if (!result) {
    studyResultContainer.hidden = true;
    studyResultContainer.replaceChildren();
    return;
  }

  const fragment = document.createDocumentFragment();

  const summary = element("div", "analysis-study-summary tabular-nums");
  const modeParts = [
    `${result.perMoveSeconds}秒/手`,
    result.parallel ? "2台並列" : "1台",
    `${result.pvMoves.length}/${MAX_STUDY_PV_PLIES}手`,
  ];
  const primaryInfo = result.pvMoves[0]?.info || result.info;
  const evalText = primaryInfo
    ? formatEvaluation(primaryInfo).replace(/^評価値：/, "")
    : null;
  const parts = [result.targetLabel, result.targetTurn, ...modeParts];
  if (evalText) {
    parts.push(evalText);
  }
  parts.forEach((part, idx) => {
    if (idx > 0) {
      const sep = element("span", "analysis-study-sep", "·");
      sep.setAttribute("aria-hidden", "true");
      summary.appendChild(sep);
    }
    summary.appendChild(element("span", "", part));
  });
  fragment.appendChild(summary);

  if (result.pvMoves.length > 0) {
    const activeStep = getActiveStudyPvStep();
    const list = element("div", "analysis-study-pv-list");
    list.setAttribute("role", "list");
    list.setAttribute("aria-label", "最善手順（最大10手先）");

    for (const pvMove of result.pvMoves) {
      const btn = element("button", "analysis-study-pv-button");
      btn.type = "button";
      btn.dataset.step = String(pvMove.step);
      btn.setAttribute("role", "listitem");
      btn.disabled = !isBoardInteractive();
      const selected = activeStep !== null && pvMove.step === activeStep;
      if (selected) {
        btn.classList.add("is-current");
        btn.setAttribute("aria-current", "step");
      }
      const compactEval = formatCompactEval(pvMove.info);
      btn.setAttribute(
        "aria-label",
        `${pvMove.step}手先 ${pvMove.displayText}${compactEval ? `（評価値 ${compactEval}）` : ""} の局面を盤面に表示`
      );
      btn.append(
        element(
          "span",
          "analysis-study-pv-step tabular-nums",
          `${pvMove.step}.`
        ),
        element("span", "analysis-study-pv-move", pvMove.displayText)
      );
      if (compactEval) {
        btn.append(
          element("span", "analysis-study-pv-eval tabular-nums", compactEval)
        );
      }
      btn.addEventListener("click", () => {
        applyStudyPvAsBranch(pvMove.step);
      });
      list.appendChild(btn);
    }

    fragment.appendChild(list);
  } else if (result.endingLabel) {
    fragment.appendChild(
      element("div", "analysis-placeholder", `終局・特殊手：${result.endingLabel}`)
    );
  } else if (result.finished) {
    fragment.appendChild(
      element("div", "analysis-placeholder", "読み筋を取得できませんでした。")
    );
  } else {
    fragment.appendChild(
      element("div", "analysis-placeholder", "最善手順を探索しています...")
    );
  }

  studyResultContainer.hidden = false;
  studyResultContainer.replaceChildren(fragment);
}

async function stopStudyEngineSafely(engine, poolIndex) {
  if (!engine) return;
  try {
    if (engine.phase === "thinking") {
      await engine.stop();
    } else if (engine.phase === "error" || engine.disposed) {
      await disposeEngineAt(poolIndex);
    }
  } catch {
    await disposeEngineAt(poolIndex);
  }
}

async function startStudy() {
  if (state.analysisRunning || state.studyRunning) return;

  const activePosition = getActivePosition();
  if (!activePosition) return;

  if (
    !activePosition.board.findKing(Color.BLACK) ||
    !activePosition.board.findKing(Color.WHITE)
  ) {
    studyStatus.textContent =
      "先手・後手の玉が盤上にそろっていないため検討できません。";
    return;
  }

  clearSelection();

  const isFreeBase = !state.record;
  const targetSfen = activePosition.sfen;
  const targetLabel = getTargetPositionLabel();
  const targetTurn = activePosition.color === Color.BLACK ? "先手番" : "後手番";
  const targetBasePly = state.record
    ? state.branch
      ? state.branch.basePly
      : state.record.current.ply
    : 0;
  let branchBaseSfen = targetSfen;
  let targetBaseDisplayText = "開始局面";
  if (state.record) {
    if (state.branch) {
      branchBaseSfen = state.branch.baseSfen;
      targetBaseDisplayText = state.branch.baseDisplayText;
    } else {
      targetBaseDisplayText =
        targetBasePly === 0 ? "開始局面" : state.record.current.displayText;
    }
  } else if (state.branch) {
    branchBaseSfen = state.branch.baseSfen;
    targetBaseDisplayText = state.branch.baseDisplayText || "元の盤面";
  }

  const prefixMoves = state.branch
    ? state.branch.moves.slice(0, state.branch.cursor).map((m) => ({ usi: m.usi }))
    : [];

  const perMoveSeconds = Number(thinkTimeSelect.value);
  const engineId = getEngineId();
  const engineConfig = ENGINE_CONFIGS[engineId];
  const workerDecision = determineWorkerCount({
    threads: engineConfig.threads,
    positionCount: MAX_STUDY_PV_PLIES,
  });
  let useParallel = workerDecision.workerCount >= 2;

  studySequenceCounter += 1;
  const studyId = `study-${studySequenceCounter}`;

  const session = {
    userCancelled: false,
    interruptedByBackground: false,
    engines: [],
  };
  activeStudySession = session;

  state.studyRunning = true;
  state.studyCancelled = false;
  state.studyResult = {
    id: studyId,
    isFreeBase,
    targetLabel,
    targetTurn,
    targetBasePly,
    targetBaseDisplayText,
    branchBaseSfen,
    targetSfen,
    prefixMoves,
    perMoveSeconds,
    parallel: useParallel,
    info: null,
    bestmove: null,
    pvMoves: [],
    endingLabel: "",
    finished: false,
  };

  updateControlStates();
  renderBoard();
  renderBranchBar();
  renderFreeBar();
  renderStudyResult();

  const totalEstimate = useParallel
    ? Math.ceil((MAX_STUDY_PV_PLIES * perMoveSeconds) / 2)
    : MAX_STUDY_PV_PLIES * perMoveSeconds;
  studyStatus.textContent =
    `${engineConfig.label}で${targetLabel}を検討中（${perMoveSeconds}秒/手 · ${useParallel ? "2台並列" : "1台"} · 目安約${totalEstimate}秒）...`;

  let rafId = null;
  let dirty = false;
  const scheduleStudyRender = () => {
    dirty = true;
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (!dirty) return;
      dirty = false;
      renderStudyResult();
    });
  };

  try {
    await pendingDisposePromise;
    if (session.userCancelled || session.interruptedByBackground) return;

    const engine0 = getOrCreateEngine(0, engineId);
    session.engines = [engine0];

    let engine1 = null;
    if (useParallel) {
      try {
        engine1 = getOrCreateEngine(1, engineId);
        session.engines = [engine0, engine1];
      } catch {
        useParallel = false;
        engine1 = null;
      }
    }

    if (!engine0.ready || (useParallel && engine1 && !engine1.ready)) {
      studyStatus.textContent = useParallel
        ? `${engineConfig.label}を2台並列で初期化しています...`
        : `${engineConfig.label}を初期化しています...`;

      const initTasks = [];
      if (!engine0.ready) {
        initTasks.push(engine0.initialize());
      }
      if (useParallel && engine1 && !engine1.ready) {
        initTasks.push(
          engine1.initialize().catch((error) => {
            if (isOutOfMemoryError(error)) {
              throw error;
            }
            console.warn("2台目の検討エンジン初期化に失敗したため1台で続行します:", error);
            useParallel = false;
            engine1 = null;
            session.engines = [engine0];
            void disposeEngineAt(1);
          })
        );
      }
      await Promise.all(initTasks);
    }

    if (session.userCancelled || session.interruptedByBackground) return;

    state.studyResult = {
      ...state.studyResult,
      parallel: useParallel,
    };
    renderStudyResult();

    let currentSfen = targetSfen;
    let predictedMove = null;
    const committedMoves = [];
    let endingLabel = "";

    const commitStep = (applied, normalizedInfo) => {
      const entry = {
        step: committedMoves.length + 1,
        usi: applied.usi,
        displayText: applied.displayText,
        sfen: applied.sfen,
        info: normalizedInfo || null,
      };
      committedMoves.push(entry);
      currentSfen = applied.sfen;

      state.studyResult = {
        ...state.studyResult,
        info: committedMoves[0]?.info || normalizedInfo || state.studyResult.info,
        bestmove: committedMoves[0]?.usi || null,
        pvMoves: committedMoves.slice(),
      };

      syncStudyBranch(state.studyResult, {
        autoCursorToFirst: committedMoves.length === 1,
      });
      renderStudyResult();
    };

    while (committedMoves.length < MAX_STUDY_PV_PLIES) {
      if (session.userCancelled || session.interruptedByBackground) break;

      const stepNumber = committedMoves.length + 1;
      const roundSfen = currentSfen;
      const roundSign = getSenteSignForSfen(roundSfen);
      const canSpeculate =
        useParallel &&
        Boolean(engine1) &&
        committedMoves.length + 1 < MAX_STUDY_PV_PLIES;

      studyStatus.textContent =
        `${engineConfig.label}で${stepNumber}/${MAX_STUDY_PV_PLIES}手目を検討中（${perMoveSeconds}秒/手 · ${useParallel ? "2台並列" : "1台"}）...`;

      let specStarted = false;
      let specMove = null;
      let specApplied = null;
      let specSign = 1;
      let specPromise = null;
      let specFatalError = null;

      const launchSpeculation = (candidateMove) => {
        if (
          !canSpeculate ||
          specStarted ||
          !engine1 ||
          session.userCancelled ||
          session.interruptedByBackground
        ) {
          return;
        }
        const applied = applySingleUsiMove(roundSfen, candidateMove);
        if (!applied) return;

        specStarted = true;
        specMove = applied.usi;
        specApplied = applied;
        specSign = getSenteSignForSfen(applied.sfen);

        specPromise = engine1
          .analyze(`position sfen ${applied.sfen}`, perMoveSeconds)
          .catch((error) => {
            if (isOutOfMemoryError(error)) {
              specFatalError = error;
              void stopStudyEngineSafely(engine0, 0);
              return null;
            }
            console.warn("先読み並列検討でエラーが発生したため1台へ切り替えます:", error);
            useParallel = false;
            engine1 = null;
            session.engines = [engine0];
            void disposeEngineAt(1);
            return null;
          });
      };

      if (canSpeculate && predictedMove) {
        launchSpeculation(predictedMove);
      }

      const res0 = await engine0.analyze(
        `position sfen ${roundSfen}`,
        perMoveSeconds,
        {
          onInfo: (info) => {
            if (session.userCancelled || session.interruptedByBackground) return;
            const normalized = normalizeInfoToSentePerspective(info, roundSign);
            if (committedMoves.length === 0) {
              state.studyResult = {
                ...state.studyResult,
                info: normalized,
              };
              scheduleStudyRender();
            }
            if (canSpeculate && !specStarted && info.pv?.[0]) {
              launchSpeculation(info.pv[0]);
            }
          },
        }
      );

      if (specFatalError) {
        throw specFatalError;
      }

      if (session.userCancelled || session.interruptedByBackground || res0.cancelled) {
        if (specPromise && engine1) {
          await stopStudyEngineSafely(engine1, 1);
          await specPromise.catch(() => {});
        }
        break;
      }

      const normalizedInfo0 = res0.info
        ? normalizeInfoToSentePerspective(res0.info, roundSign)
        : null;

      if (res0.bestmove && Object.hasOwn(SPECIAL_BEST_MOVE_LABELS, res0.bestmove)) {
        endingLabel = SPECIAL_BEST_MOVE_LABELS[res0.bestmove];
        if (specPromise && engine1) {
          await stopStudyEngineSafely(engine1, 1);
          await specPromise.catch(() => {});
        }
        break;
      }

      const applied0 = applySingleUsiMove(roundSfen, res0.bestmove);
      if (!applied0) {
        if (specPromise && engine1) {
          await stopStudyEngineSafely(engine1, 1);
          await specPromise.catch(() => {});
        }
        break;
      }

      commitStep(applied0, normalizedInfo0);

      const specHit =
        Boolean(specPromise) &&
        specMove === applied0.usi &&
        committedMoves.length < MAX_STUDY_PV_PLIES;

      if (specHit && specApplied) {
        studyStatus.textContent =
          `${engineConfig.label}で${committedMoves.length + 1}/${MAX_STUDY_PV_PLIES}手目の先読み結果を受信中...`;
        const res1 = await specPromise;

        if (session.userCancelled || session.interruptedByBackground || res1?.cancelled) {
          break;
        }

        if (res1) {
          const normalizedInfo1 = res1.info
            ? normalizeInfoToSentePerspective(res1.info, specSign)
            : null;

          if (res1.bestmove && Object.hasOwn(SPECIAL_BEST_MOVE_LABELS, res1.bestmove)) {
            endingLabel = SPECIAL_BEST_MOVE_LABELS[res1.bestmove];
            break;
          }

          const applied1 = applySingleUsiMove(specApplied.sfen, res1.bestmove);
          if (applied1) {
            commitStep(applied1, normalizedInfo1);
            predictedMove = res1.info?.pv?.[1] || null;
            continue;
          }
        }
        predictedMove = res0.info?.pv?.[1] || null;
      } else {
        if (specPromise && engine1) {
          await stopStudyEngineSafely(engine1, 1);
          await specPromise.catch(() => {});
        }
        predictedMove = res0.info?.pv?.[1] || null;
      }
    }

    if (session.interruptedByBackground) {
      if (state.studyResult) {
        state.studyResult = {
          ...state.studyResult,
          parallel: useParallel,
          endingLabel: endingLabel || state.studyResult.endingLabel,
          finished: true,
        };
      }
      studyStatus.textContent =
        "バックグラウンド移行のため検討を停止しました。必要な場合は再度「この局面を検討」を押してください。";
      return;
    }

    if (session.userCancelled) {
      if (state.studyResult) {
        state.studyResult = {
          ...state.studyResult,
          parallel: useParallel,
          endingLabel: endingLabel || state.studyResult.endingLabel,
          finished: true,
        };
      }
      studyStatus.textContent =
        committedMoves.length > 0
          ? `検討を停止しました（${committedMoves.length}手まで分岐1手目から反映済み）。`
          : "検討を停止しました。";
      return;
    }

    state.studyResult = {
      ...state.studyResult,
      parallel: useParallel,
      endingLabel: endingLabel || state.studyResult.endingLabel,
      finished: true,
    };

    const shownPlies = committedMoves.length;
    studyStatus.textContent =
      shownPlies > 0
        ? `検討完了（${engineConfig.label} · ${perMoveSeconds}秒/手 · ${useParallel ? "2台並列" : "1台"} · ${shownPlies}手先まで分岐1手目から反映済み）。`
        : endingLabel
          ? `検討完了（${endingLabel}）。`
          : `検討完了（${engineConfig.label}）。`;
  } catch (error) {
    if (session.interruptedByBackground) {
      studyStatus.textContent =
        "バックグラウンド移行のため検討を停止しました。必要な場合は再度「この局面を検討」を押してください。";
      return;
    }

    if (session.userCancelled) {
      studyStatus.textContent = "検討を停止しました。";
      return;
    }

    console.error("指定局面検討エラー:", error);
    if (isOutOfMemoryError(error)) {
      disposeAllEngines();
      clearSharedEngineCaches();
      studyStatus.textContent =
        "検討エラー：メモリ不足（out of memory）が発生しました。他のタブを閉じるか、軽量な「水匠」へ切り替えてお試しください。";
    } else {
      studyStatus.textContent =
        `検討エラー：${error?.message || String(error)}`;
    }
    if (state.studyResult) {
      state.studyResult = { ...state.studyResult, finished: true };
    }
  } finally {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (activeStudySession === session) {
      activeStudySession = null;
    }
    state.studyRunning = false;
    updateControlStates();
    renderBoard();
    renderBranchBar();
    renderFreeBar();
    renderStudyResult();
  }
}

async function stopStudy() {
  if (!state.studyRunning || !activeStudySession) return;

  state.studyCancelled = true;
  activeStudySession.userCancelled = true;
  stopStudyButton.disabled = true;
  studyStatus.textContent = "検討を停止しています。";

  const engines = Array.isArray(activeStudySession.engines)
    ? activeStudySession.engines.slice()
    : [];

  await Promise.allSettled(
    engines.map((engine, index) => stopStudyEngineSafely(engine, index))
  );
}

studyButton.addEventListener("click", startStudy);
stopStudyButton.addEventListener("click", stopStudy);

startAnalysisButton.addEventListener("click", startAnalysis);

stopAnalysisButton.addEventListener("click", async () => {
  if (!state.analysisRunning) return;

  state.analysisCancelled = true;
  if (activeAnalysisSession) {
    activeAnalysisSession.userCancelled = true;
    activeAnalysisSession.pausedForBackground = false;
    activeAnalysisSession.wakeVisibilityWaiters();
  }
  stopAnalysisButton.disabled = true;
  engineStatus.textContent = "解析を停止しています。";

  try {
    if (activeScheduler) {
      await activeScheduler.stop();
    }
  } catch (error) {
    console.error("解析停止エラー:", error);
  } finally {
    for (let index = 0; index < enginePool.length; index++) {
      const pooled = enginePool[index];
      if (pooled && (pooled.phase === "error" || pooled.disposed)) {
        disposeEngineAt(index);
      }
    }
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    if (state.studyRunning && activeStudySession) {
      activeStudySession.interruptedByBackground = true;
      disposeAllEngines();
      clearSharedEngineCaches();
      return;
    }

    const session = activeAnalysisSession;
    if (state.analysisRunning && session && !session.userCancelled) {
      session.interruptedByBackground = true;
      session.pausedForBackground = true;
      engineStatus.textContent =
        `バックグラウンド移行のため解析を一時停止しています（完了 ${session.resultsByPly.size} / ${session.positions.length}局面 · 画面に戻ると再開します）。`;

      if (activeScheduler) {
        try {
          void activeScheduler.stop();
        } catch {
          // バックグラウンド移行時の停止エラーは無視する
        }
      }

      disposeAllEngines();
      clearSharedEngineCaches();
      return;
    }

    if (!state.analysisRunning && enginePool.length > 0) {
      disposeAllEngines();
      clearSharedEngineCaches();
    }
    return;
  }

  if (document.visibilityState === "visible") {
    const session = activeAnalysisSession;
    if (session) {
      session.pausedForBackground = false;
      if (!session.userCancelled && session.interruptedByBackground) {
        engineStatus.textContent =
          `画面に復帰したため解析を再開しています（完了 ${session.resultsByPly.size} / ${session.positions.length}局面）...`;
      }
      session.wakeVisibilityWaiters();
    }
  }
});

window.addEventListener("pagehide", () => {
  if (activeStudySession) {
    activeStudySession.userCancelled = true;
  }
  if (activeAnalysisSession) {
    activeAnalysisSession.userCancelled = true;
    activeAnalysisSession.pausedForBackground = false;
    activeAnalysisSession.wakeVisibilityWaiters();
  }
  if (activeScheduler) {
    try {
      void activeScheduler.stop();
    } catch {
      // ページ離脱時の停止エラーは無視する
    }
  }
  disposeAllEngines();
  clearSharedEngineCaches();
});

function restoreAnalysisPageState() {
  let saved = null;

  try {
    const raw = sessionStorage.getItem(
      ANALYSIS_RELOAD_STATE_KEY
    );

    if (!raw) return;

    sessionStorage.removeItem(ANALYSIS_RELOAD_STATE_KEY);
    saved = JSON.parse(raw);
  } catch (error) {
    console.error("解析画面の状態復元に失敗しました:", error);
    return;
  }

  if (saved?.version !== 1) return;

  const inputText =
    typeof saved.inputText === "string"
      ? saved.inputText
      : "";

  input.value = inputText;

  if (VALID_ANALYSIS_TIMES.includes(String(saved.thinkTime))) {
    thinkTimeSelect.value = String(saved.thinkTime);
  }

  if (
    saved.wasLoaded === true &&
    typeof saved.loadedKifuText === "string" &&
    saved.loadedKifuText.trim()
  ) {
    input.value = saved.loadedKifuText;
    loadKifu();
    input.value = inputText;
  }
}

restoreAnalysisPageState();
