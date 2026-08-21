const shelf = document.getElementById("shelf");
const shelfSidebar = document.getElementById("shelf-sidebar");
const shelfToggle = document.getElementById("shelf-toggle");
const shelfSummary = document.getElementById("shelf-summary");
const shelfSummaryMini = document.getElementById("shelf-summary-mini");
const chatLog = document.getElementById("chat-log");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const logToggle = document.getElementById("log-toggle");
const llmLogList = document.getElementById("llm-log-list");
const logCount = document.getElementById("log-count");

const STORAGE_KEY = "shelfVisibility";
let isShelfCollapsed = localStorage.getItem(STORAGE_KEY) === "collapsed";
let tempExpandTimer = null;

function updateShelfUI(collapsed = isShelfCollapsed) {
  shelfSidebar.classList.toggle("collapsed", collapsed);
  shelfToggle.setAttribute("aria-expanded", String(!collapsed));
}

shelfToggle.addEventListener("click", () => {
  if (tempExpandTimer) {
    clearTimeout(tempExpandTimer);
    tempExpandTimer = null;
  }
  isShelfCollapsed = !isShelfCollapsed;
  localStorage.setItem(STORAGE_KEY, isShelfCollapsed ? "collapsed" : "expanded");
  updateShelfUI();
});

updateShelfUI();

const TOOL_LABEL = { borrow: "借书", return: "还书", search: "找书", add: "加书" };
const AGENT_LABEL = { circulation: "借阅智能体", reference: "参考咨询智能体", librarian: "图书管理员智能体" };
const PROVIDER_LABEL = { openai: "真实模型", local: "本地规则", multica: "Multica 智能体" };

async function loadShelf(highlightId) {
  try {
    const res = await fetch("/api/books");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { books } = await res.json();
    renderShelf(books, highlightId);
  } catch (err) {
    showError(shelf, err);
  }
}

function renderShelf(books, highlightId) {
  const total = books.length;
  const available = books.filter(b => b.state === "available").length;
  const summaryText = `共 ${total} 本 · ${available} 本在馆`;
  if (shelfSummary) shelfSummary.textContent = summaryText;
  if (shelfSummaryMini) shelfSummaryMini.textContent = summaryText;

  if (books.length === 0) {
    shelf.innerHTML = `<p class="loading">书架还是空的。</p>`;
    return;
  }
  shelf.innerHTML = books
    .map((b) => {
      const changed = b.id === highlightId ? " changed" : "";
      return `
      <article class="book${changed}" data-id="${b.id}">
        <h2 class="book-title">${escapeHtml(b.title)}</h2>
        <p class="book-author">${escapeHtml(b.author)}</p>
        <p class="book-desc">${escapeHtml(b.description)}</p>
        <span class="book-state ${b.state}">${b.state === "borrowed" ? "已借出" : "在馆"}</span>
      </article>`;
    })
    .join("");

  if (highlightId) {
    if (isShelfCollapsed) {
      updateShelfUI(false);
      if (tempExpandTimer) clearTimeout(tempExpandTimer);
      tempExpandTimer = setTimeout(() => {
        updateShelfUI(true);
        tempExpandTimer = null;
      }, 2000);
    }

    setTimeout(() => {
      document.querySelectorAll(".book.changed").forEach((el) => el.classList.remove("changed"));
    }, 1500);
  }
}

function appendMessage(role, text) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  div.textContent = text;
  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
  return div;
}

function intentChain(log) {
  if (!log.intent) return "未识别意图 → 图书管理员智能体(兜底)";
  const tool = TOOL_LABEL[log.intent.tool] ?? log.intent.tool;
  return `模型/规则判定:${tool}「${log.intent.query}」 → 路由规则分派给 ${AGENT_LABEL[log.agent] ?? log.agent}`;
}

function renderInteraction(interaction) {
  const phase = interaction.phase === "decide" ? "意图路由" : "回复生成";
  const badge = interaction.ok ? `<span class="log-badge ok">成功</span>` : `<span class="log-badge fail">失败/降级</span>`;
  const raw = interaction.rawOutput
    ? `<pre class="log-code">${escapeHtml(interaction.rawOutput)}</pre>`
    : `<p class="log-muted">(无模型输出 — ${interaction.provider === "local" ? "本地规则" : "调用失败"})</p>`;
  return `
    <details class="log-call">
      <summary>${phase} · ${PROVIDER_LABEL[interaction.provider] ?? "未知"} · ${interaction.durationMs}ms ${badge}</summary>
      <p class="log-label">系统提示(prompt)</p>
      <pre class="log-code">${escapeHtml(interaction.systemPrompt)}</pre>
      <p class="log-label">用户消息</p>
      <pre class="log-code">${escapeHtml(interaction.userMessage)}</pre>
      <p class="log-label">模型原始输出</p>
      ${raw}
    </details>
  `.trim();
}

function renderHits(books) {
  if (!books) return "";
  if (books.length === 0) {
    return `<p class="log-meta">命中书目:无</p>`;
  }
  const items = books
    .map(
      (b) =>
        `<li>《${escapeHtml(b.title)}》${escapeHtml(b.author)}(${b.state === "borrowed" ? "已借出" : "在馆"})</li>`
    )
    .join("");
  return `
    <p class="log-meta">命中书目(${books.length}):</p>
    <ul class="log-hits">${items}</ul>
  `.trim();
}

function logDetails(log) {
  const calls = log.interactions.length
    ? log.interactions.map(renderInteraction).join("\n")
    : `<p class="log-muted">未调用模型 — 本地规则直接处理(信息见上)。</p>`;
  const providerBadge = PROVIDER_LABEL[log.provider] ?? "未知";
  return `
    <div class="log-entry">
      <p class="log-title">${intentChain(log)}</p>
      <p class="log-meta">${escapeHtml(log.message)} · ${providerBadge} · ${escapeHtml(log.createdAt)}</p>
      <p class="log-meta">结果:${escapeHtml(log.result.message)}</p>
      ${renderHits(log.result.books)}
      ${calls}
    </div>
  `;
}

async function fetchLogById(logId) {
  const res = await fetch(`/api/llm-logs?id=${logId}`);
  if (!res.ok) return null;
  const { log } = await res.json();
  return log;
}

function appendBubbleLog(logId, bubble) {
  const detail = document.createElement("details");
  detail.className = "bubble-log";
  const summary = document.createElement("summary");
  summary.textContent = "查看 LLM 交互";
  detail.appendChild(summary);
  detail.addEventListener("toggle", async () => {
    if (!detail.open || detail.querySelector(".log-entry")) return;
    const placeholder = document.createElement("p");
    placeholder.className = "log-muted";
    placeholder.textContent = "加载中…";
    detail.appendChild(placeholder);
    const log = await fetchLogById(logId);
    placeholder.remove();
    if (log) {
      detail.insertAdjacentHTML("beforeend", logDetails(log));
    } else {
      placeholder.textContent = "未找到该日志。";
      detail.appendChild(placeholder);
    }
  });
  bubble.appendChild(detail);
}

async function loadLogPanel() {
  try {
    const res = await fetch("/api/llm-logs?limit=20");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { logs } = await res.json();
    logCount.textContent = String(logs.length);
    if (!llmLogList.hidden) {
      llmLogList.innerHTML = logs.length ? logs.map(logDetails).join("\n") : `<p class="log-muted">暂无日志。</p>`;
    }
  } catch {
    logCount.textContent = "?";
  }
}

logToggle.addEventListener("click", () => {
  const open = llmLogList.hidden;
  llmLogList.hidden = !open;
  logToggle.setAttribute("aria-expanded", String(open));
  logToggle.querySelector(".log-caret").textContent = open ? "▾" : "▸";
  if (open) loadLogPanel();
});

chatForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;
  chatInput.value = "";
  appendMessage("user", text);
  const thinking = document.createElement("div");
  thinking.className = "msg bot thinking";
  thinking.textContent = "智能体正在处理,可能需要一两分钟…";
  chatLog.appendChild(thinking);
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text }),
    });
    const data = await res.json();
    thinking.remove();
    const bubble = appendMessage("bot", data.reply.message);
    if (data.reply.logId) {
      appendBubbleLog(data.reply.logId, bubble);
    }
    if (data.reply.changed) {
      loadShelf(data.reply.bookId);
    }
    loadLogPanel();
  } catch (err) {
    thinking.remove();
    appendMessage("bot", `出错了:${err.message}`);
  }
});

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showError(container, err) {
  container.innerHTML = `<p class="loading">出错了:${escapeHtml(err.message)}</p>`;
}

loadShelf();
loadLogPanel();