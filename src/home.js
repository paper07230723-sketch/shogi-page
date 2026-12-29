
import "./home.css";

const app = document.querySelector("#app");

if (!app) {
  throw new Error("ホーム画面の表示先 (#app) が見つかりません。");
}

const home = document.createElement("main");
home.className = "home-shell";

home.innerHTML = `
  <header class="home-header">
    <div class="home-brand">
      <span class="home-brand-mark" aria-hidden="true">将</span>
      <span>SHOGI AI</span>
    </div>

    <h1>戦型指定型将棋AI</h1>

    <p class="home-description">
      将棋の棋譜の振り返りに。<br />
      棋譜解析を利用できます。
    </p>
  </header>

  <div class="feature-grid" aria-label="機能選択">

    <a
      class="feature-card feature-card--link"
      href="./analysis.html"
      aria-labelledby="analysis-title"
      aria-describedby="analysis-description"
    >
      <span class="feature-card__topline">
        ANALYSIS MODE
      </span>

      <span class="feature-card__icon" aria-hidden="true">
        📈
      </span>

      <span class="feature-card__title" id="analysis-title">
        棋譜解析
      </span>

      <span
        class="feature-card__description"
        id="analysis-description"
      >
        KIF形式の棋譜を読み込み、
        盤面や指し手を確認できます。
        AIによる評価機能も追加予定です。
      </span>

      <span class="feature-card__action">
        棋譜解析を始める
        <span aria-hidden="true">→</span>
      </span>
    </a>

  </div>

  <footer class="home-footer">
    戦型指定型将棋AI
  </footer>
`;

app.replaceChildren(home);
