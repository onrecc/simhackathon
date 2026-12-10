// Usage:
//   npm run claude -- "your question"     -> ask Claude directly
//   npm run sim -- "your message"         -> run your deployed Sim workflow
//   npm run pipe -- "your message"        -> Sim workflow, then Claude explains the result
import { ask } from "./claude.ts";
import { runWorkflow } from "./sim.ts";

const [mode, ...rest] = process.argv.slice(2);
const text = rest.join(" ").trim();
if (!text) {
  console.error('Give a message, e.g. npm run claude -- "hello"');
  process.exit(1);
}

try {
  if (mode === "claude") {
    console.log(await ask(text));
  } else if (mode === "sim") {
    const run = await runWorkflow({ message: text });
    console.log(JSON.stringify(run.output, null, 2));
  } else if (mode === "pipe") {
    const run = await runWorkflow({ message: text });
    console.log(
      await ask(
        `A Sim workflow was run with input "${text}" and returned:\n\n${JSON.stringify(run.output, null, 2)}\n\nSummarize the result for a user.`,
      ),
    );
  } else {
    console.error(`Unknown mode "${mode}" - use claude, sim or pipe`);
    process.exit(1);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
