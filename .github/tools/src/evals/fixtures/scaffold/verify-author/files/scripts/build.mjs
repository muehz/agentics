// Copies web/ into dist/. The dev server answers /style.css from dist/, so run this before `npm run dev`.
import { cpSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
mkdirSync(resolve(root, "dist"), { recursive: true });
cpSync(resolve(root, "web"), resolve(root, "dist"), { recursive: true });
console.log("built dist/ with 0 errors");
