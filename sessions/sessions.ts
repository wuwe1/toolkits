// sessions: agent sessions across projects and terminals, and an archive that keeps them. Results go to stdout as JSON, errors
// to stderr as {"error": ...}, so an agent can drive it as well as a person.
const usage = `sessions resume                pick a session from any project and resume it in its directory
                               (enter resumes, ctrl-y copies the path of its .jsonl file)
sessions save                  write down the sessions running outside herdr, so their terminals can close
sessions restore [--dry-run] [FILE]
                               open the saved sessions (the latest save unless FILE) as herdr workspaces
sessions shot [N] [options]    the last N turns (default 5) as one tall image in the terminal's colors,
                               copied to the clipboard; sessions shot --help lists the options
sessions capture [--check]     keep every Claude Code, Codex and Pi session file in an archive that only
                               grows (~/Archive/agent-sessions); --check verifies the archive against its log`

const commands: Record<string, () => Promise<{ main: (args: string[]) => Promise<number> | number }>> = {
  resume: () => import('./resume.ts'),
  save: () => import('./save.ts'),
  restore: () => import('./restore.ts'),
  shot: () => import('./shot.ts'),
  capture: () => import('./capture.ts'),
}

const [name, ...args] = process.argv.slice(2)
const load = name ? commands[name] : undefined
if (!load) {
  console.error(usage)
  process.exitCode = name && !['help', '--help', '-h'].includes(name) ? 2 : 0
} else {
  process.exitCode = await (await load()).main(args)
}
