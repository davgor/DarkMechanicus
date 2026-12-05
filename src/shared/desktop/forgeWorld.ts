interface ForgeProject {
  folder: string
  repository: string
}

export interface ForgeWorld {
  version: 1
  owner: string
  projects: ForgeProject[]
  syncMinutes: number
}

export interface ForgeMemberStatus {
  readiness: 'ready' | 'preparing' | 'removed'
  syncing: boolean
  error: string | null
  /** Ticket records of this member the world's last sync went ahead past, one `member: path: reason` per line. */
  warning: string | null
}

export interface ForgeApi {
  memberStatus(root: string, member: string): Promise<ForgeMemberStatus>
  connect(folder: string, repository: string, publish: boolean): Promise<string>
  restore(member: string, mode: 'db' | 'repo'): Promise<string | null>
  pickConvert(world: string): Promise<void>
  convert(world: string, source: string, options?: { force: true }): Promise<void>
  /** `warning` names, one per line, each member record the last sync went ahead past (`member: path: reason`). */
  status(folder: string): Promise<{ last: number | null; error: string | null; warning: string | null }>
  sync(folder: string): Promise<void>
  create(folder: string): Promise<void>
  add(folder: string, repository: string, name: string): Promise<void>
  interval(folder: string, minutes: number): Promise<void>
}
