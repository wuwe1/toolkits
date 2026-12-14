// What is running now, from Claude Code's and herdr's own CLIs rather than their state files
import { execFileSync } from 'node:child_process'

import type { Running } from './saved.ts'

function out(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

export function running(): Running[] {
  return JSON.parse(out('claude', ['agents', '--json'])) as Running[]
}

export function argv(pid: number): string[] {
  try {
    return out('ps', ['-o', 'command=', '-p', String(pid)])
      .trim()
      .split(/\s+/)
  } catch {
    return [] // it exited meanwhile
  }
}

export function herdrUp(): boolean {
  try {
    return /^status: running$/m.test(out('herdr', ['status', 'server']))
  } catch {
    return false
  }
}

type AgentList = { result: { agents: { agent_session?: { value?: string } }[] } }

// The Claude sessions in herdr panes, by the id herdr's Claude hook reported
export function herdrSessions(): Set<string> {
  if (!herdrUp()) return new Set()
  const { result } = JSON.parse(out('herdr', ['agent', 'list'])) as AgentList
  return new Set(result.agents.flatMap((a) => a.agent_session?.value ?? []))
}

export function herdr(args: string[]): string {
  return out('herdr', args)
}
