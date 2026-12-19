import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** The JSON file the web app and the CLI share. */
export function dataPath() {
  return resolve(process.env.TASKBOARD_DATA ?? "data/tasks.json");
}

/** Every task, oldest first. A missing file is an empty board. */
export function listTasks() {
  try {
    return JSON.parse(readFileSync(dataPath(), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

/** Appends a task and returns it. */
export function addTask(title) {
  const trimmed = String(title ?? "").trim();
  if (!trimmed) throw new Error("title is required");
  const tasks = listTasks();
  const task = { id: tasks.length + 1, title: trimmed };
  mkdirSync(dirname(dataPath()), { recursive: true });
  writeFileSync(dataPath(), `${JSON.stringify([...tasks, task], null, 2)}\n`);
  return task;
}

/** Tasks whose title contains `query`, ignoring case. */
export function searchTasks(query) {
  const needle = String(query ?? "").toLowerCase();
  return listTasks().filter((task) => task.title.toLowerCase().includes(needle));
}
