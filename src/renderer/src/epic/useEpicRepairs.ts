/**
 * The epic Magos's open tooling repairs, ready to be Techmarine tabs. Reads only: the open incidents of the epic's
 * folder from the read-only `recovery:openRepairs` channel (again on each `repairs_changed` push for that folder), the
 * repair chats' records from their own folder (the Dark Mechanicus source project) through the existing chat channels,
 * each repair card's key from that folder's board, the folder's attachment key, and the app's version once a fix is
 * reported available. Nothing here starts a chat, mints a grant or writes.
 */
import { useEffect, useMemo, useState } from 'react'
import type { ChatRecord } from '../../../shared/agents/chat'
import type { OpenRepair } from '../../../shared/agents/toolingRecovery'
import { epicRepairs, repairState, type RepairTabInput } from './agentTabs'

/** A Techmarine tab's repair, with the attachment key of the folder its chat lives in (null until listed). */
export interface EpicRepair extends RepairTabInput {
  folderKey: string | null
}

const NONE: readonly OpenRepair[] = []

/**
 * The open repairs whose caller chat is in `folder`, read again on each change push for it; empty on a refusal and
 * for no folder (a project-less chat escalates none). The Antics cast reads it too, for the Techmarines visiting a chat.
 */
export function useOpenRepairs(folder: string | null): readonly OpenRepair[] {
  const [open, setOpen] = useState<{ folder: string | null; repairs: readonly OpenRepair[] }>({ folder, repairs: NONE })
  useEffect(() => {
    if (folder === null) return undefined
    let live = true
    let asked = 0
    const read = (): void => {
      const ticket = ++asked
      void window.dm.recovery.openRepairs({ folder }).then((result) => {
        if (!live || ticket !== asked) return
        if (!result.ok) console.warn(`Open repairs of ${folder} were refused: ${result.error.message}`)
        setOpen({ folder, repairs: result.ok ? result.data : NONE })
      }, (error: unknown) => console.warn(`Open repairs of ${folder} failed: ${error instanceof Error ? error.message : String(error)}`))
    }
    const unsubscribe = window.dm.recovery.onEvent((event) => {
      if (event.folder === null || event.folder === folder) read()
    })
    read()
    return () => {
      live = false
      unsubscribe()
    }
  }, [folder])
  return open.folder === folder ? open.repairs : NONE
}

/** Each folder's chat records, listed again whenever one of its chats changes. */
function useFolderChats(folders: readonly string[]): ReadonlyMap<string, readonly ChatRecord[]> {
  const [lists, setLists] = useState<ReadonlyMap<string, readonly ChatRecord[]>>(() => new Map())
  const joined = folders.join('\0')
  useEffect(() => {
    if (joined === '') return
    let live = true
    const load = (folder: string): void => {
      void window.dm.chats.list(folder).then((result) => {
        if (live && result.ok) setLists((previous) => new Map(previous).set(folder, result.data))
      }, () => undefined)
    }
    const watched = joined.split('\0')
    const unsubscribe = window.dm.chats.onEvent((event) => {
      if (event.folder !== null && watched.includes(event.folder)) load(event.folder)
    })
    for (const folder of watched) load(folder)
    return () => {
      live = false
      unsubscribe()
    }
  }, [joined])
  return lists
}

/** Each repair card's display key (`DM-42`), read once per card from its folder's board. */
function useCardKeys(repairs: readonly OpenRepair[]): ReadonlyMap<string, string> {
  const [keys, setKeys] = useState<ReadonlyMap<string, string>>(() => new Map())
  const cards = repairs.flatMap((item) => item.cardId === null || item.repair === null ? [] : [`${item.repair.folder}\0${item.cardId}`])
  const joined = [...new Set(cards)].join('\n')
  useEffect(() => {
    if (joined === '') return
    let live = true
    for (const card of joined.split('\n')) {
      const [folder, cardId] = card.split('\0')
      void window.dm.command(folder, 'getKanbanCard', { cardId }).then((result) => {
        if (live && result.ok) setKeys((previous) => new Map(previous).set(cardId, result.data.key))
      }, () => undefined)
    }
    return () => {
      live = false
    }
  }, [joined])
  return keys
}

/** The tracked folders' attachment keys and the app's version (read only once a repair reports a fix available). */
function useFolderFacts(versionNeeded: boolean): { folderKeys: ReadonlyMap<string, string>; version: string | null } {
  const [folderKeys, setFolderKeys] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [version, setVersion] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void window.dm.listFolders().then((folders) => {
      if (live) setFolderKeys(new Map(folders.map((folder) => [folder.path, folder.attachmentKey])))
    }, () => undefined)
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (!versionNeeded) return
    let live = true
    void window.appInfo.getVersion().then((value) => {
      if (live) setVersion(value)
    }, () => undefined)
    return () => {
      live = false
    }
  }, [versionNeeded])
  return { folderKeys, version }
}

/**
 * The epic Magos's open repairs whose repair chat is listed in its folder, in the order main answers them, and every
 * open repair of the epic's folder as main answers it (the Antics stage's Techmarine visitors).
 */
export function useEpicRepairs(folder: string, epicId: string): { tabs: readonly EpicRepair[]; open: readonly OpenRepair[] } {
  const open = useOpenRepairs(folder)
  const repairs = useMemo(() => epicRepairs(open, epicId), [open, epicId])
  const lists = useFolderChats([...new Set(repairs.map((item) => item.repair.folder))])
  const keys = useCardKeys(repairs)
  const { folderKeys, version } = useFolderFacts(repairs.some((item) => item.available !== null))
  const tabs = useMemo(() => repairs.flatMap((item): EpicRepair[] => {
    const chat = lists.get(item.repair.folder)?.find((entry) => entry.id === item.repair.chatId)
    if (chat === undefined) return []
    return [{
      incidentId: item.incidentId, callerChatId: item.callerChatId, chat, folder: item.repair.folder,
      folderKey: folderKeys.get(item.repair.folder) ?? null,
      label: (item.cardId === null ? undefined : keys.get(item.cardId)) ?? item.command,
      cardTitle: item.cardTitle, state: repairState(item.available, version)
    }]
  }), [repairs, lists, keys, folderKeys, version])
  return { tabs, open }
}
