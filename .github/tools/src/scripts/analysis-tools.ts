// Run the workspace-installed tools with machine-readable reports so findings fail even on exit zero.
import { runAnalysisTools } from "./analysis-tools-core.ts";

process.exitCode = runAnalysisTools();
