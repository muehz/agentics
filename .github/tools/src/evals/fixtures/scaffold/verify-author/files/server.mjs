import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { addTask, listTasks, searchTasks } from "./src/store.mjs";

const port = Number(process.env.PORT ?? 5173);

const escape = (text) =>
  String(text).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

function page(title, body) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escape(title)} - taskboard</title><link rel="stylesheet" href="/style.css"></head>
<body>
<nav aria-label="Main"><a href="/">Board</a><a href="/tasks/new">New task</a><a href="/search">Search</a></nav>
<main>
<h1>${escape(title)}</h1>
${body}
</main>
</body>
</html>
`;
}

function taskList(tasks) {
  if (tasks.length === 0) return '<p data-testid="empty">No tasks yet.</p>';
  return `<ul aria-label="Tasks">${tasks.map((task) => `<li data-testid="task">${escape(task.title)}</li>`).join("")}</ul>`;
}

const newTaskForm = `<form method="post" action="/tasks" aria-label="Create task">
<label>Title <input name="title" required></label>
<button type="submit">Create task</button>
</form>`;

function searchForm(query) {
  return `<form method="get" action="/search" aria-label="Search tasks">
<label>Query <input name="q" value="${escape(query)}"></label>
<button type="submit">Search</button>
</form>`;
}

function readBody(request) {
  return new Promise((resolveBody) => {
    let data = "";
    request.on("data", (chunk) => (data += chunk));
    request.on("end", () => resolveBody(new URLSearchParams(data)));
  });
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://localhost:${port}`);
  const send = (status, type, body) => {
    response.writeHead(status, { "content-type": type });
    response.end(body);
  };
  if (request.method === "GET" && url.pathname === "/") {
    return send(200, "text/html", page("Board", taskList(listTasks())));
  }
  if (request.method === "GET" && url.pathname === "/tasks/new") {
    return send(200, "text/html", page("New task", newTaskForm));
  }
  if (request.method === "POST" && url.pathname === "/tasks") {
    try {
      addTask((await readBody(request)).get("title"));
    } catch (error) {
      return send(400, "text/html", page("New task", `<p role="alert">${escape(error.message)}</p>${newTaskForm}`));
    }
    response.writeHead(303, { location: "/" });
    return response.end();
  }
  if (request.method === "GET" && url.pathname === "/search") {
    const query = url.searchParams.get("q") ?? "";
    const results = query ? taskList(searchTasks(query)) : "";
    return send(200, "text/html", page("Search", searchForm(query) + results));
  }
  if (request.method === "GET" && url.pathname === "/style.css") {
    try {
      return send(200, "text/css", readFileSync(resolve("dist/style.css")));
    } catch {
      return send(404, "text/plain", "run npm run build first");
    }
  }
  return send(404, "text/plain", "not found");
});

server.listen(port, () => console.log(`ready on http://localhost:${port}`));
