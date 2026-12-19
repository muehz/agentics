#!/usr/bin/env node
import { addTask, listTasks } from "../src/store.mjs";

const [command, ...rest] = process.argv.slice(2);

if (command === "add") {
  try {
    const task = addTask(rest.join(" "));
    console.log(`added #${task.id}: ${task.title}`);
  } catch (error) {
    console.error(`taskboard: ${error.message}`);
    process.exit(2);
  }
} else if (command === "list") {
  const tasks = listTasks();
  if (tasks.length === 0) console.log("no tasks");
  for (const task of tasks) console.log(`#${task.id} ${task.title}`);
} else {
  console.error("usage: taskboard add <title> | taskboard list");
  process.exit(2);
}
