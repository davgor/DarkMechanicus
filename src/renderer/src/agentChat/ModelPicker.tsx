import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import type { AgentChatModelChoice, AgentChatTransfer, ChatModelsView } from '../../../shared/agents/agentChat'
import type { AgentId } from '../../../shared/desktop/api'
import { thinkingLevelSchema, type ThinkingLevel } from '../../../shared/agents/chat'
import { featuredModels, providerLabel, type ChatModelCatalog, type ChatModelOption } from '../../../shared/agents/models'
import type { CommandResult } from '../../../shared/desktop/api'
import { Icon } from '../components/Icon'
import type { AgentChatState } from './agentChatModel'
import './modelPicker.css'

/** Each effort as the chip and the Effort control name it; short enough for five segments side by side. */
const EFFORT_LABELS: Readonly<Record<ThinkingLevel, string>> = {
  off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max'
}
const BUSY_HINT = 'Applies to next response'
/** The chip and the menu item of no model chosen (`onDefault`): OMP starts on the person's configured default. */
const DEFAULT_LABEL = 'Default'
const DEFAULT_NOTES: Readonly<Record<ChatModelCatalog, string>> = { omp: 'OMP’s own choice', codex: 'Codex’s own choice', antigravity: 'Antigravity’s own choice' }
/** The menu's height bounds, and the gap it keeps between its top and the edge of whatever clips it. */
const MENU_MIN_PX = 160
const MENU_MAX_PX = 600
const MENU_CLEARANCE_PX = 18

interface ModelPickerProps {
  /** The chat's model (Skitarii `provider/id`, Codex and Antigravity bare id) and thinking level as its snapshot reports them, and whether it is busy. */
  state: Pick<AgentChatState, 'model' | 'thinking' | 'status'> & Partial<Pick<AgentChatState, 'transfer'>>
  /** Reads the chat's model catalog (`agentChat:models`): its own host's and, for a chat that may move, the other host's. */
  load(): Promise<CommandResult<ChatModelsView>>
  /** Switches the chat's model and effort (`agentChat:setModel`) once. */
  choose(choice: AgentChatModelChoice): Promise<CommandResult<unknown>>
  /** Moves the chat to the other host's model and effort (`agentChat:transfer`) once; a picker without it lists only its own host. */
  transfer?(target: AgentChatTransfer): Promise<CommandResult<unknown>>
  /**
   * Offers Default first, for a chat not created yet (New chat, Start run, the Lexmechanic card): no model and no
   * effort, so OMP starts on the person's configured default. The chip reads Default while no model is chosen.
   */
  onDefault?(): void
  /**
   * Whose catalog it is (default `omp`). A Skitarii one shows the latest model of each line by provider, the rest under
   * More models. A Codex one is short: flat, in `model/list` order, its default model marked, each model starting on
   * its default effort; the chat names its model by the bare id. An Antigravity one is flat in its `session/new` order the same way.
   */
  catalog?: ChatModelCatalog
}

type Catalog = { status: 'loading' } | { status: 'ready'; options: ChatModelOption[]; other?: OtherHost } | { status: 'failed'; message: string }
type Choice = { option: ChatModelOption; effort: ThinkingLevel | null }
/** A model of the chat's own host, or (`other`) of the host a pick moves the chat to. */
type Draft = { option: ChatModelOption; other: boolean }
type Apply = (draft: Draft, effort: ThinkingLevel | null) => void
type Group = { provider: string; label: string; models: ChatModelOption[] }
/** The other host of Skitarii and Antigravity, as `agentChat:models` offers it. */
type OtherHost = NonNullable<ChatModelsView['other']>
const MOVE_REFUSED = 'This chat cannot move to another host now.'

const isLevel = (value: string): value is ThinkingLevel => thinkingLevelSchema.safeParse(value).success
const keyOf = (option: ChatModelOption): string => `${option.provider}/${option.id}`
/** How the chat's snapshot names the model: Skitarii as `provider/id`, Codex by its bare id. */
const storedAs = (option: ChatModelOption, catalog: ChatModelCatalog): string => (catalog === 'omp' ? keyOf(option) : option.id)
const effortsOf = (option: ChatModelOption): ThinkingLevel[] => option.efforts.filter(isLevel)
const messageOf = (cause: unknown, fallback: string): string => cause instanceof Error ? cause.message : fallback

/** The model's name under its provider's heading: `Claude Opus 5.5` reads `Opus 5.5`; other names stay whole. */
function shortName(option: ChatModelOption): string {
  const prefix = `${providerLabel(option.provider)} `
  return option.name.startsWith(prefix) && option.name.length > prefix.length ? option.name.slice(prefix.length) : option.name
}

/** `1M`, `272K`; null when the catalog gives no context window. */
function contextLabel(tokens: number | null): string | null {
  if (tokens === null || tokens <= 0) return null
  return tokens >= 1_000_000 ? `${Number((tokens / 1_000_000).toFixed(1))}M` : `${Math.round(tokens / 1_000)}K`
}

/**
 * The effort a model starts on in the menu: the chat's current one when it takes it, else the model's own default
 * (Codex `defaultReasoningEffort`), else Medium, else its lowest.
 */
function startingEffort(option: ChatModelOption, thinking: ThinkingLevel | null): ThinkingLevel | null {
  const efforts = effortsOf(option)
  if (thinking !== null && efforts.includes(thinking)) return thinking
  const own = efforts.find((level) => level === option.defaultEffort)
  if (own !== undefined) return own
  return efforts.includes('medium') ? 'medium' : efforts[0] ?? null
}

/**
 * What the chip reads: the switch in flight, else the chat's model by its catalog name (its id before the catalog
 * arrives). A chat that reports no model starts on OMP's own default, so it reads Default, with no effort: the
 * thinking level a modelless session reports (`off`) is not one the person chose.
 */
function chipText(current: ChatModelOption | null, { model, thinking }: { model: string | null; thinking: ThinkingLevel | null }, pending: Choice | null): string {
  let name: string
  if (pending !== null) name = shortName(pending.option)
  else if (current !== null) name = shortName(current)
  else if (model !== null) name = model.slice(model.indexOf('/') + 1)
  else return DEFAULT_LABEL
  const effort = pending === null ? thinking : pending.effort
  return effort === null ? name : `${name} · ${EFFORT_LABELS[effort]}`
}

/**
 * The chat's catalog, read once per chat and again on `retry`: after a failure, or (a Codex chat) when it came back
 * empty, since its chip mounts before its app-server is ready and lists nothing until it is.
 */
function useCatalog(load: ModelPickerProps['load']): { catalog: Catalog; retry(): void } {
  const [catalog, setCatalog] = useState<Catalog>({ status: 'loading' })
  const request = useRef(0)
  const read = useCallback(() => {
    const sequence = ++request.current
    setCatalog({ status: 'loading' })
    load().then(
      (result) => {
        if (sequence === request.current) setCatalog(result.ok ? { status: 'ready', options: result.data.current, ...(result.data.other === undefined ? {} : { other: result.data.other }) } : { status: 'failed', message: result.error.message })
      },
      (cause: unknown) => {
        if (sequence === request.current) setCatalog({ status: 'failed', message: messageOf(cause, 'The models could not be read.') })
      }
    )
  }, [load])
  useEffect(() => {
    read()
    return () => { request.current++ }
  }, [read])
  return { catalog, retry: read }
}

/**
 * One switch at a time: the choice in flight, the last failure, and whether a switch made while the agent worked still
 * waits for its next response (cleared once the turn ends).
 */
function useModelSwitch({ choose, transfer }: Pick<ModelPickerProps, 'choose' | 'transfer'>, busy: boolean, other: { agentId: AgentId; source: ChatModelCatalog } | null) {
  const [pending, setPending] = useState<Choice | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [queued, setQueued] = useState(false)
  useEffect(() => {
    if (!busy) setQueued(false)
  }, [busy])
  async function apply({ option, other: moves }: Draft, effort: ThinkingLevel | null): Promise<void> {
    if (pending !== null) return
    setError(null)
    setPending({ option, effort })
    try {
      const thinking = effort === null ? {} : { effort }
      const result = moves && other !== null && transfer !== undefined
        ? await transfer({ agent: other.agentId, model: storedAs(option, other.source), ...(effort === null ? {} : { thinking: effort }) })
        : await choose({ provider: option.provider, modelId: option.id, ...thinking })
      if (!result.ok) setError(result.error.message)
      else if (busy) setQueued(true)
    } catch (cause) {
      setError(messageOf(cause, 'The model could not be switched.'))
    } finally {
      setPending(null)
    }
  }
  return { pending, error, queued, apply }
}

/** Closes the menu on a press outside the picker while it is open. */
function useDismiss(open: boolean, anchor: RefObject<HTMLElement>, close: (focusChip: boolean) => void): void {
  useEffect(() => {
    if (!open) return undefined
    const onPress = (event: MouseEvent): void => {
      if (!(event.target instanceof Node && anchor.current?.contains(event.target))) close(false)
    }
    document.addEventListener('mousedown', onPress)
    return () => document.removeEventListener('mousedown', onPress)
  }, [open, anchor, close])
}

/**
 * A Skitarii, Codex or Antigravity chat's model chip, just left of Send: `Opus 5.5 · High`. It opens an upward menu of the chat's
 * models (Skitarii: the latest model of each line by provider, a More models expander with every other model; Codex:
 * its short list as listed), and an Effort control for the chosen model.
 * Choosing a model and effort switches the chat once; the chip spins while it runs and reverts with an inline error
 * when it fails. While the agent works, the switch applies to its next response, and the chip says it is queued.
 */
export function ModelPicker({ state, load, choose, transfer, onDefault, catalog: source = 'omp' }: ModelPickerProps): JSX.Element {
  const busy = state.status === 'busy'
  const thinking = state.thinking ?? null
  const { catalog, retry } = useCatalog(load)
  const current = currentOption(catalog, source, state.model)
  const [open, setOpen] = useState(false)
  const chip = useRef<HTMLButtonElement>(null)
  const anchor = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const close = useCallback((focusChip: boolean) => {
    setOpen(false)
    if (focusChip) chip.current?.focus()
  }, [])
  useDismiss(open, anchor, close)
  const change = useModelSwitch({ choose, transfer }, busy, moveTarget(catalog, transfer, source))
  function toggle(): void {
    if (open) return close(false)
    setOpen(true)
    if (needsReload(catalog, source)) retry()
  }
  return (
    <div className="model-picker" ref={anchor}>
      {change.error !== null && <span className="model-picker-error" role="alert">{change.error}</span>}
      <ModelChip chipRef={chip} open={open} menuId={menuId} label={chipText(current, { model: state.model ?? null, thinking }, change.pending)}
        spinning={change.pending !== null} queued={change.queued} busy={busy} toggle={toggle} close={close} />
      {open && <ModelMenu id={menuId} anchor={anchor} catalog={catalog} source={source} current={current} thinking={thinking} busy={busy} queued={change.queued}
        move={state.transfer ?? null} retry={retry} close={close} apply={(draft, effort) => {
          close(true)
          void change.apply(draft, effort)
        }} {...fallbackOf(state.model, onDefault, close)} />}
    </div>
  )
}

/** The chat's model as its own catalog lists it; null before the catalog arrives or for a model it does not list. */
function currentOption(catalog: Catalog, source: ChatModelCatalog, model: string | null | undefined): ChatModelOption | null {
  return catalog.status === 'ready' ? catalog.options.find((option) => storedAs(option, source) === model) ?? null : null
}

/** Where a pick from the other host's group moves the chat: that host's agent, and how its chats name a model. */
function moveTarget(catalog: Catalog, transfer: ModelPickerProps['transfer'], source: ChatModelCatalog): { agentId: AgentId; source: ChatModelCatalog } | null {
  if (catalog.status !== 'ready' || catalog.other === undefined || transfer === undefined) return null
  return { agentId: catalog.other.agentId, source: otherSource(source) }
}

/** The catalog of the other one of Skitarii and Antigravity. */
const otherSource = (source: ChatModelCatalog): ChatModelCatalog => (source === 'omp' ? 'antigravity' : 'omp')

/** After a failure, or (a Codex chat) an empty list, opening the menu reads the catalog again. */
const needsReload = (catalog: Catalog, source: ChatModelCatalog): boolean =>
  catalog.status === 'failed' || (source === 'codex' && catalog.status === 'ready' && catalog.options.length === 0)

/** The Default item (`onDefault`) of a chat that is not created yet; nothing for a live chat. */
function fallbackOf(model: string | null | undefined, onDefault: (() => void) | undefined, close: (focusChip: boolean) => void): { fallback?: Fallback } {
  return onDefault === undefined ? {} : { fallback: { checked: model == null, choose: () => { close(true); onDefault() } } }
}

function ModelChip({ chipRef, open, menuId, label, spinning, queued, busy, toggle, close }: {
  chipRef: RefObject<HTMLButtonElement>
  open: boolean
  menuId: string
  label: string
  spinning: boolean
  queued: boolean
  busy: boolean
  toggle(): void
  close(focusChip: boolean): void
}): JSX.Element {
  // Enter and Space open it as the native button they press; the arrows open it too, and Escape closes it in place.
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !open) {
      event.preventDefault()
      toggle()
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
  }
  return (
    <button ref={chipRef} type="button" className="model-picker-chip" aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? menuId : undefined} aria-busy={spinning} aria-label={`Model: ${label}${queued ? ', queued' : ''}`}
      title={busy ? BUSY_HINT : 'Model and effort'} onClick={toggle} onKeyDown={onKeyDown}>
      {spinning && <span className="model-picker-spinner" aria-hidden="true" />}
      <span className="model-picker-label">{label}</span>
      {queued && <span className="model-picker-queued">queued</span>}
      <Icon name="chevron-down" size={12} />
    </button>
  )
}

interface MenuProps {
  /** The picker the menu opens upward from. */
  anchor: RefObject<HTMLElement>
  id: string
  catalog: Catalog
  /** Whose catalog it is: a Codex one shows flat, in `model/list` order. */
  source: ChatModelCatalog
  current: ChatModelOption | null
  thinking: ThinkingLevel | null
  busy: boolean
  queued: boolean
  /** The snapshot's word on whether the chat may move (`transfer`): the other host's group is disabled, with its reason, while it may not. */
  move: { allowed: boolean; reason: string | null } | null
  retry(): void
  apply: Apply
  close(focusChip: boolean): void
  /** The Default item (`onDefault`): whether it is the choice, and choosing it. */
  fallback?: Fallback
}

/**
 * The height free above `element` inside the window and every ancestor that clips or scrolls (the epic stage), less a
 * clearance, bounded to 160–600 px: the menu opens upward from the chip and must not run past what clips it.
 */
function roomAbove(element: HTMLElement): number {
  let top = 0
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (getComputedStyle(node).overflowY !== 'visible') top = Math.max(top, node.getBoundingClientRect().top)
  }
  return Math.max(MENU_MIN_PX, Math.min(MENU_MAX_PX, element.getBoundingClientRect().top - top - MENU_CLEARANCE_PX))
}

/** Bounds the open menu's height to the room above its anchor, measured once as it opens. */
function useMenuRoom(menu: RefObject<HTMLElement>, anchor: RefObject<HTMLElement>): void {
  useLayoutEffect(() => {
    if (menu.current !== null && anchor.current !== null) menu.current.style.maxHeight = `${roomAbove(anchor.current)}px`
  }, [menu, anchor])
}

type FocusTarget = 'model' | 'effort' | 'first'
const FOCUS_SELECTORS: Readonly<Record<FocusTarget, string>> = {
  model: '[data-model][aria-checked="true"]', effort: '[data-effort][aria-checked="true"]', first: '[data-model]'
}

/**
 * Focuses the menu's checked model when it opens and the target of each later request once it has rendered; a request
 * waits until its element exists, so a catalog that arrives after the menu opened still gets focus.
 */
function useMenuFocus(menu: RefObject<HTMLElement>): (target: FocusTarget) => void {
  const request = useRef<FocusTarget | null>('model')
  useLayoutEffect(() => {
    const root = menu.current
    if (request.current === null || root === null) return
    const target = root.querySelector<HTMLElement>(FOCUS_SELECTORS[request.current]) ?? root.querySelector<HTMLElement>('[data-menu-item]')
    if (target === null) return
    target.focus()
    request.current = null
  })
  return useCallback((target: FocusTarget) => { request.current = target }, [])
}

/** Where each navigation key moves focus among `count` items from `at` (-1 when none has focus). */
const NAVIGATION: Readonly<Record<string, (at: number, count: number) => number>> = {
  ArrowDown: (at, count) => (at + 1) % count,
  ArrowUp: (at, count) => (at <= 0 ? count - 1 : at - 1),
  Home: () => 0,
  End: (_at, count) => count - 1
}

/** The filter after a key: one more printable character, one fewer on Backspace; null for any other key. */
function typed(event: KeyboardEvent, query: string): string | null {
  if (event.key === 'Backspace') return query === '' ? null : query.slice(0, -1)
  const printable = event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey
  return printable ? query + event.key : null
}

/** The featured models (`featuredModels`) and the More groups whose names hold the filter, each grouped by provider. */
function visibleModels({ featured, more }: { featured: ChatModelOption[]; more: Group[] }, query: string): { featured: Group[]; more: Group[] } {
  const needle = query.toLowerCase()
  const matches = (option: ChatModelOption): boolean => option.name.toLowerCase().includes(needle)
  const groups: Group[] = []
  for (const option of featured.filter(matches)) {
    const group = groups.at(-1)
    if (group?.provider === option.provider) group.models.push(option)
    else groups.push({ provider: option.provider, label: providerLabel(option.provider), models: [option] })
  }
  return { featured: groups, more: more.map((group) => ({ ...group, models: group.models.filter(matches) })).filter((group) => group.models.length > 0) }
}

/** A Codex or Antigravity catalog as one flat group in its own order, nothing under More; a Skitarii one by `featuredModels`. */
function menuGroups(options: ChatModelOption[], source: ChatModelCatalog): { featured: ChatModelOption[]; more: Group[] } {
  return source === 'omp' ? featuredModels(options) : { featured: options, more: [] }
}

/** The other host's models the filter leaves, grouped as that host's menu would; null when the catalog offers no other host. */
function otherGroups(catalog: Catalog, source: ChatModelCatalog, query: string): { host: OtherHost; groups: Group[] } | null {
  if (catalog.status !== 'ready' || catalog.other === undefined) return null
  const shown = visibleModels(menuGroups(catalog.other.options, otherSource(source)), query)
  return { host: catalog.other, groups: [...shown.featured, ...shown.more] }
}

/** Escape and Tab close the menu, the arrows move among the enabled items, a printable key filters; any other key is left alone. */
function menuKeys(event: KeyboardEvent<HTMLDivElement>, { menu, query, setQuery, focus, close }: {
  menu: RefObject<HTMLElement>; query: string; setQuery(query: string): void; focus(target: FocusTarget): void; close(focusChip: boolean): void
}): void {
  const navigate = NAVIGATION[event.key]
  const filter = typed(event, query)
  if (event.key === 'Escape') {
    event.stopPropagation()
    close(true)
  } else if (event.key === 'Tab') return close(false)
  else if (navigate !== undefined) {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[data-menu-item]:not(:disabled)') ?? [])]
    items[navigate(items.indexOf(document.activeElement as HTMLElement), items.length)]?.focus()
  } else if (filter !== null) {
    setQuery(filter)
    focus('first')
  } else return
  event.preventDefault()
}

/** The open menu: models by provider, More models, Effort; arrows move, typing filters by name, Escape closes. */
function ModelMenu({ id, anchor, catalog, source, current, thinking, busy, queued, move, retry, apply, close, fallback }: MenuProps): JSX.Element {
  const groups = useMemo(() => menuGroups(catalog.status === 'ready' ? catalog.options : [], source), [catalog, source])
  const [draft, setDraft] = useState<Draft | null>(current === null ? null : { option: current, other: false })
  const [query, setQuery] = useState('')
  const [moreOpen, setMoreOpen] = useState(() => current !== null && !groups.featured.includes(current))
  const menu = useRef<HTMLDivElement>(null)
  const focus = useMenuFocus(menu)
  useMenuRoom(menu, anchor)
  const shown = visibleModels(groups, query)
  const other = otherGroups(catalog, source, query)
  function pick(option: ChatModelOption, moves = false): void {
    if (effortsOf(option).length === 0) return apply({ option, other: moves }, null)
    setDraft({ option, other: moves })
    focus('effort')
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => menuKeys(event, { menu, query, setQuery, focus, close })
  return (
    <div id={id} ref={menu} className="model-picker-menu glass-strong" role="menu" aria-label="Model and effort" onKeyDown={onKeyDown}>
      <MenuStatus catalog={catalog} busy={busy} queued={queued} query={query} empty={shown.featured.length + shown.more.length + (other?.groups.length ?? 0) === 0} retry={retry} />
      <ModelList shown={shown} other={other} hasMore={groups.more.length > 0} draft={draft} source={source} fallback={fallback} move={move} pick={pick}
        more={{ open: moreOpen, query, toggle: () => setMoreOpen(!moreOpen) }} />
      {draft !== null && <EffortControl draft={draft} current={current} thinking={thinking} apply={apply} close={close} />}
    </div>
  )
}

/** The More models expander (while nothing filters) and, open or filtering, the groups under it. */
function MoreModels({ groups, hasMore, more, checked, pick }: {
  groups: Group[]; hasMore: boolean; more: { open: boolean; query: string; toggle(): void }; checked: string | null; pick(option: ChatModelOption): void
}): JSX.Element {
  const showMore = more.open || more.query !== ''
  return (
    <>
      {more.query === '' && hasMore && (
        <button type="button" role="menuitem" className="model-picker-more" aria-expanded={showMore} data-menu-item tabIndex={-1} onClick={more.toggle}>
          <Icon name={showMore ? 'chevron-down' : 'chevron-right'} size={12} />More models
        </button>
      )}
      {showMore && groups.map((group) => <ModelGroup key={`more:${group.provider}`} group={group} name={`More ${group.label}`} checked={checked} pick={pick} />)}
    </>
  )
}

/** The menu's list: Default, the current host's groups, More models, then the other host's group. */
function ModelList({ shown, other, hasMore, draft, source, fallback, move, pick, more }: {
  shown: { featured: Group[]; more: Group[] }
  other: ReturnType<typeof otherGroups>
  hasMore: boolean
  draft: Draft | null
  source: ChatModelCatalog
  fallback: Fallback | undefined
  move: MenuProps['move']
  pick(option: ChatModelOption, moves?: boolean): void
  more: { open: boolean; query: string; toggle(): void }
}): JSX.Element {
  const checked = draft === null || draft.other ? null : keyOf(draft.option)
  return (
    <div className="model-picker-list">
      <DefaultItem fallback={fallback} query={more.query} draft={draft === null ? null : draft.option} source={source} />
      {shown.featured.map((group) => <ModelGroup key={group.provider} group={group} name={group.label} checked={checked} pick={pick} />)}
      <MoreModels groups={shown.more} hasMore={hasMore} more={more} checked={checked} pick={pick} />
      {other !== null && other.groups.length > 0 && <OtherHostGroup host={other.host} groups={other.groups} move={move}
        checked={draft?.other === true ? keyOf(draft.option) : null} pick={(option) => pick(option, true)} />}
    </div>
  )
}

/** The menu's notes: the busy hint, the filter, and the catalog while it loads, fails or holds nothing to show. */
function MenuStatus({ catalog, busy, queued, query, empty, retry }: {
  catalog: Catalog; busy: boolean; queued: boolean; query: string; empty: boolean; retry(): void
}): JSX.Element {
  return (
    <>
      {busy && <p className="model-picker-hint">{queued ? `Queued · ${BUSY_HINT.toLowerCase()}` : BUSY_HINT}</p>}
      {query !== '' && <p className="model-picker-hint" aria-live="polite">Filter: {query}</p>}
      {catalog.status === 'loading' && <p className="model-picker-hint">Loading models…</p>}
      {catalog.status === 'failed' && <div className="model-picker-hint">
        <span role="alert">{catalog.message}</span>{' '}
        <button type="button" role="menuitem" className="model-picker-retry" data-menu-item tabIndex={-1} onClick={retry}>Retry</button>
      </div>}
      {catalog.status === 'ready' && empty
        && <p className="model-picker-hint">{query === '' ? 'No models are available.' : `No model matches “${query}”.`}</p>}
    </>
  )
}

type Fallback = { checked: boolean; choose(): void }

/** Default, above the models while nothing filters them: no model and no effort, so the agent starts on its configured default. */
function DefaultItem({ fallback, query, draft, source }: {
  fallback: Fallback | undefined; query: string; draft: ChatModelOption | null; source: ChatModelCatalog
}): JSX.Element | null {
  if (fallback === undefined || query !== '') return null
  const checked = fallback.checked && draft === null
  return (
    <div role="group" aria-label={DEFAULT_LABEL} className="model-picker-group">
      <button type="button" role="menuitemradio" aria-checked={checked} className="model-picker-item" data-menu-item data-model tabIndex={-1}
        onClick={fallback.choose}>
        <span className="model-picker-check" aria-hidden="true">{checked && <Icon name="check" size={14} strokeWidth={2} />}</span>
        <span className="model-picker-name">{DEFAULT_LABEL}</span>
        <span className="model-picker-context">{DEFAULT_NOTES[source]}</span>
      </button>
    </div>
  )
}

/** One provider's models under its heading; each shows its name, context window and whether it reads images. */
function ModelGroup({ group, name, checked, pick, disabled = false, quiet = false }: {
  group: Group; name: string; checked: string | null; pick(option: ChatModelOption): void; disabled?: boolean; quiet?: boolean
}): JSX.Element {
  return (
    <div role="group" aria-label={name} className="model-picker-group">
      {!quiet && <div className="model-picker-heading" aria-hidden="true">{group.label}</div>}
      {group.models.map((option) => {
        const context = contextLabel(option.contextWindow)
        const isChecked = checked === keyOf(option)
        return (
          <button key={keyOf(option)} type="button" role="menuitemradio" aria-checked={isChecked} className="model-picker-item"
            data-menu-item data-model tabIndex={-1} disabled={disabled} onClick={() => pick(option)}>
            <span className="model-picker-check" aria-hidden="true">{isChecked && <Icon name="check" size={14} strokeWidth={2} />}</span>
            <span className="model-picker-name">{shortName(option)}</span>
            {option.isDefault === true && <span className="model-picker-context"><span className="sr-only">, </span>default</span>}
            {context !== null && <span className="model-picker-context"><span className="sr-only">, context </span>{context}</span>}
            {option.images && <span className="model-picker-images" title="Reads images">
              <Icon name="image" size={14} /><span className="sr-only">, reads images</span>
            </span>}
          </button>
        )
      })}
    </div>
  )
}

/**
 * The other host's models under its own name, with the hint that a pick moves the chat there; while the chat may not
 * move (the snapshot's `transfer`), the rows are disabled and the reason shows. A host that holds a session of this
 * chat is marked `session kept`.
 */
function OtherHostGroup({ host, groups, move, checked, pick }: {
  host: OtherHost; groups: Group[]; move: MenuProps['move']; checked: string | null; pick(option: ChatModelOption): void
}): JSX.Element {
  const allowed = move?.allowed === true
  return (
    <div role="group" aria-label={host.displayName} className="model-picker-host" data-disabled={allowed ? undefined : 'true'}>
      <div className="model-picker-host-heading">
        <span className="model-picker-host-name">{host.displayName}</span>
        {host.kept && <span className="model-picker-kept">session kept</span>}
      </div>
      <p className="model-picker-hint">Moves this chat to {host.displayName}</p>
      {!allowed && <p className="model-picker-hint model-picker-refusal" role="note">{move?.reason ?? MOVE_REFUSED}</p>}
      {groups.map((group) => <ModelGroup key={group.provider} group={group} name={`${host.displayName} ${group.label}`} checked={checked} pick={pick}
        disabled={!allowed} quiet={groups.length === 1} />)}
    </div>
  )
}

/**
 * The chosen model's efforts as a segmented control. Choosing one switches to the chosen model at that effort, once;
 * the chat's own model and effort only close the menu.
 */
function EffortControl({ draft, current, thinking, apply, close }: {
  draft: Draft; current: ChatModelOption | null; thinking: ThinkingLevel | null; apply: Apply; close(focusChip: boolean): void
}): JSX.Element | null {
  const efforts = effortsOf(draft.option)
  const selected = startingEffort(draft.option, thinking)
  const own = !draft.other && draft.option === current
  if (efforts.length === 0) return null
  return (
    <div className="model-picker-effort" role="group" aria-label="Effort">
      <span className="model-picker-effort-label" aria-hidden="true">
        {own ? 'Effort' : `Effort for ${shortName(draft.option)}: choose one to ${draft.other ? 'move' : 'switch'}`}
      </span>
      <div className="model-picker-segments">
        {efforts.map((level) => (
          <button key={level} type="button" role="menuitemradio" aria-checked={level === selected} className="model-picker-segment"
            data-menu-item data-effort tabIndex={-1}
            onClick={() => (own && level === thinking ? close(true) : apply(draft, level))}>{EFFORT_LABELS[level]}</button>
        ))}
      </div>
    </div>
  )
}
