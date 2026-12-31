import "./home.css";

const app = document.querySelector("#app");

if (!app) {
  throw new Error("ホーム画面の表示先 (#app) が見つかりません。");
}

app.innerHTML = `
  <div class="home-page-shell">
    <header class="site-topbar">
      <div class="site-topbar-inner">
        <a class="topbar-brand" href="./index.html">
          <img class="topbar-brand-mark" src="./favicon-192x192.png" alt="" width="32" height="32" decoding="async" />
          <span class="topbar-brand-title">KifuScope</span>
        </a>

        <nav class="topbar-nav" aria-label="メインナビゲーション">
          <a class="topbar-nav-link is-active" href="./index.html" aria-current="page">ホーム</a>
          <a class="topbar-nav-link" href="./analysis.html">棋譜解析</a>
        </nav>
      </div>
    </header>

    <main class="home-main">
      <section class="home-hero" aria-labelledby="home-title">
        <h1 id="home-title">KifuScope</h1>
        <p class="home-lead">
          ブラウザ内で完結する将棋の棋譜解析ツール。<br class="home-br-desktop" />
          KIF棋譜の振り返りから、平手での自由操作・最大10手先の検討まで行えます。
        </p>

        <div class="home-cta-group">
          <a class="home-cta-primary" href="./analysis.html">
            棋譜解析を開く
            <span aria-hidden="true">→</span>
          </a>
        </div>

        <p class="home-meta">
          KIF形式対応
          <span aria-hidden="true">·</span>
          棋譜は外部送信されません
          <span aria-hidden="true">·</span>
          棋譜なしでも操作可能
        </p>
      </section>

      <section class="home-engines" aria-labelledby="engines-heading">
        <div class="home-section-head">
          <h2 id="engines-heading">選べるAIエンジン</h2>
          <p class="home-section-note">
            端末の性能や目的に合わせて、解析画面からいつでも切り替えられます。
          </p>
        </div>

        <div class="engine-grid">
          <article class="engine-item">
            <div class="engine-item-header">
              <h3>水匠</h3>
              <span class="engine-spec tabular-nums">軽量 · 1スレッド</span>
            </div>
            <p class="engine-item-body">
              メモリ消費が少なく、スマートフォンや軽量な環境でも安定して動作します。普段の棋譜チェックにおすすめです。
            </p>
          </article>

          <article class="engine-item">
            <div class="engine-item-header">
              <h3>つようら王11mini</h3>
              <span class="engine-spec tabular-nums">バランス重視 · 4スレッド</span>
            </div>
            <p class="engine-item-body">
              大局観と棋力のバランスに優れた軽量版です（水匠5よりR150以上）。PCなどでじっくり検討したいときに向いています。
            </p>
          </article>

          <article class="engine-item">
            <div class="engine-item-header">
              <h3>つようら王11micro</h3>
              <span class="engine-spec tabular-nums">速度重視 · 4スレッド</span>
            </div>
            <p class="engine-item-body">
              評価データがコンパクトで探索速度（NPS）が高いのが特長です。大局観はminiより控えめですが、手早く候補手を見たいときに便利です。
            </p>
          </article>
        </div>
      </section>
    </main>

    <footer class="home-footer">
      <div class="home-footer-inner">
        <span class="home-footer-brand">KifuScope</span>
        <nav class="home-footer-links" aria-label="フッターナビゲーション">
          <a href="./index.html">ホーム</a>
          <a href="./analysis.html">棋譜解析</a>
        </nav>
      </div>
    </footer>
  </div>
`;
