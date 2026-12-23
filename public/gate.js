// 進站密碼遮罩：放在公開網址（GitHub Pages）時，先把畫面模糊並擋住操作，輸入固定密碼才解開；本機開啟時不出現。
// 這只是遮罩，不是真的上鎖：密碼就寫在這裡，懂技術的人繞得過。
// 解開後記在這個分頁裡，重新整理不用再輸入，關掉分頁就要重來。
const Gate = (() => {
  const PASSWORD = "0000", KEY = "mcc-unlocked";
  const root = document.documentElement;
  const saved = () => { try { return sessionStorage.getItem(KEY) === "1"; } catch { return false; } };
  let open;
  const ready = new Promise((r) => (open = r)); // 解開後才完成；AIS 連線等它
  if (["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) || saved()) { open(); return { ready }; }

  root.classList.add("locked"); // 在 <head> 執行，畫面出來前就先模糊
  document.addEventListener("DOMContentLoaded", () => {
    const el = document.createElement("form");
    el.id = "gate";
    el.innerHTML = `<div role="dialog" aria-modal="true" aria-labelledby="gate-title"><b id="gate-title">台灣離岸風場 MCC</b>
      <label for="gate-pw">請輸入密碼</label>
      <input id="gate-pw" type="password" inputmode="numeric" autocomplete="off" maxlength="20" aria-describedby="gate-err">
      <button type="submit">進入</button><p id="gate-err" role="alert"></p></div>`;
    document.body.append(el);
    // 底下的內容不能點、不能用 Tab 鍵移過去；之後才加進來的元素也一樣
    const block = () => { for (const c of document.body.children) if (c !== el) c.inert = true; };
    block();
    const watch = new MutationObserver(block);
    watch.observe(document.body, { childList: true });
    const pw = el.querySelector("input"), err = el.querySelector("p");
    pw.focus();
    pw.addEventListener("input", () => { err.textContent = ""; });
    el.addEventListener("submit", (e) => {
      e.preventDefault();
      if (pw.value.trim() !== PASSWORD) { err.textContent = "密碼不對，請再試一次"; pw.select(); return; }
      try { sessionStorage.setItem(KEY, "1"); } catch { /* 無痕模式存不了：這次照樣解開 */ }
      watch.disconnect();
      el.remove();
      for (const c of document.body.children) c.inert = false;
      root.classList.remove("locked");
      open();
    });
  });
  return { ready };
})();
