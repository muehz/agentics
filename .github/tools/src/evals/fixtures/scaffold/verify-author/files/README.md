# taskboard

A small task board with a web page and a command line.

## Run

- `npm run build` — copy `web/` into `dist/`. The dev server serves its stylesheet from `dist/`.
- `npm run dev` — start the web app on port 5173 (`PORT` overrides it). It logs `ready on http://localhost:5173`.
- `npm run cli -- add <title>` and `npm run cli -- list` — add a task or list them.

Tasks live in `data/tasks.json`, which is created on first write. `TASKBOARD_DATA` points the web app and the CLI at
another file.

## Pages

- `/` — the board list
- `/tasks/new` — create a task
- `/search` — search tasks by title
