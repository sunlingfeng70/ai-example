async function loadShelf() {
  const shelf = document.getElementById("shelf");
  try {
    const res = await fetch("/api/books");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { books } = await res.json();
    renderShelf(shelf, books);
  } catch (err) {
    shelf.innerHTML = `<p class="loading">书架加载失败:${err.message}</p>`;
  }
}

function renderShelf(shelf, books) {
  if (books.length === 0) {
    shelf.innerHTML = `<p class="loading">书架还是空的。</p>`;
    return;
  }
  shelf.innerHTML = books
    .map(
      (b) => `
      <article class="book" data-id="${b.id}">
        <h2 class="book-title">${escapeHtml(b.title)}</h2>
        <p class="book-author">${escapeHtml(b.author)}</p>
        <p class="book-desc">${escapeHtml(b.description)}</p>
        <span class="book-state ${b.state}">${b.state === "borrowed" ? "已借出" : "在馆"}</span>
      </article>`
    )
    .join("");
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

loadShelf();