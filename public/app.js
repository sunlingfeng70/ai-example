const shelf = document.getElementById("shelf");
const chatLog = document.getElementById("chat-log");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");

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
}

chatForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;
  chatInput.value = "";
  appendMessage("user", text);
  const thinking = document.createElement("div");
  thinking.className = "msg bot thinking";
  thinking.textContent = "…";
  chatLog.appendChild(thinking);
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text }),
    });
    const data = await res.json();
    thinking.remove();
    appendMessage("bot", data.reply.message);
    if (data.reply.changed) {
      loadShelf(data.reply.bookId);
    }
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