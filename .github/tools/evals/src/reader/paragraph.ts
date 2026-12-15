/**
 * Appended to `prompt.md` in a reader request's launch input; `prompt.md` on
 * disk is unchanged. It starts with a newline, so it always begins a line.
 */
export const READER_PARAGRAPH = `
Packet reader: this paragraph replaces any earlier instruction about running commands or reading line ranges to inspect packet files. Packet files can be read only through the read_packet_file tool, one page at a time; list_packet_files lists every packet file with its size and page count. Read every page of the target (when one is named) and of the pinned scenario bank (already sliced to the evaluated scenario). If you open any other file belonging to the target skill, read every page of it too, because a target-skill file read in part fails incomplete_read; cross-skill references and other optional files may be read selectively. Before emitting your final answer, finish any pages listed in a response's pending incomplete files trailer.
`;

/**
 * Appended to `grader.md` in a reader-lane grader's launch input; `grader.md`
 * on disk is unchanged. It starts with a newline, so it always begins a line.
 */
export const GRADER_READER_PARAGRAPH = `
Packet reader: this paragraph replaces any earlier instruction about running shell commands or reading byte ranges to inspect grading evidence files. Grading evidence files can be read only through the read_packet_file tool, one page at a time (returning exact UTF-8 text directly without shell codepage conversion); list_packet_files lists every staged evidence file with its size and page count. Read every page of _eval/identity.json, _eval/subject-turns.json, _eval/bank.md, _eval/rubric.md, _eval/subject-response.txt, _eval/artifacts.json, and _eval/reader-receipts.json, plus any captured artifact payload under _eval/artifacts/ and any evaluated skill guidance file you consult under skills/. Before emitting your final scorecard JSON, finish any unread pages listed in a response's pending incomplete files trailer.
`;

/**
 * Appended after `READER_PARAGRAPH` when a reader lane has declared output
 * artifacts to write on disk, so the reader-only restriction cannot be misread
 * as forbidding declared artifact writes in the working directory.
 */
export function readerArtifactParagraph(
  artifactWrites: readonly string[],
): string {
  if (artifactWrites.length === 0) return "";
  return (
    "\nDeclared output artifacts: the packet-reader restriction applies only to reading packet files. " +
    `You have write access to the current working directory to create these declared output files on disk: ${artifactWrites.join(", ")}. ` +
    "Write each declared file on disk at its exact relative path (using your file-writing tool, such as Write or apply_patch) without modifying any other file.\n"
  );
}

/**
 * Appended after `READER_PARAGRAPH` when a reader lane executes inside a
 * disposable temporary git repository, clarifying that packet guidance comes
 * from `read_packet_file` while real file and shell tools operate on the
 * isolated working-directory repository.
 */
export function readerWorkspaceParagraph(workspaceExecution: boolean): string {
  if (!workspaceExecution) return "";
  return (
    "\nDisposable workspace repository: the packet-reader restriction applies only to reading evaluation packet files (the target skill, references, and scenario bank). " +
    "Your current working directory is an isolated, disposable temporary git repository staged specifically for this scenario. " +
    "Use your workspace-scoped file and shell tools to inspect, edit, create files, and run git or CLI commands directly inside the current working directory. " +
    "Never access paths outside the current working directory, configure remotes, or make network calls. Report only real observed file contents, commit hashes, diffs, and command outputs.\n"
  );
}
