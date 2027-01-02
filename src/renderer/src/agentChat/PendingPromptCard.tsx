import { useId, useRef, useState } from 'react'
import type { AgentChatAnswer, PendingPrompt } from '../../../shared/agents/agentChat'
import { formatCallsign } from '../../../shared/agents/callsign'
import type { CommandResult } from '../../../shared/desktop/api'
import { DesktopLockNote } from './DesktopLockNote'
import { useDesktopLock } from './useDesktopControlOwners'
import { visibleText } from './visibleText'
import './pendingPrompt.css'

interface Props {
  prompt: PendingPrompt | null
  /** Answers the prompt; none shows it read-only, with no answer controls (a watch-only chat). */
  answer?: (request: AgentChatAnswer) => Promise<CommandResult<null>>
  /** A summoned agent's callsign: the card is its prompt docked in its parent's view, and its heading names it. */
  from?: string
}

type WithoutPromptId<T> = T extends unknown ? Omit<T, 'promptId'> : never
/** An answer without its prompt id: one option, a multi question's options, or every field of a form prompt. */
type Choice = WithoutPromptId<AgentChatAnswer>
type Option = { id: string; label: string; description?: string }
type QuestionPrompt = Extract<PendingPrompt, { kind: 'question' }>
type ApprovalPrompt = Extract<PendingPrompt, { kind: 'approval' }>
type FormField = NonNullable<QuestionPrompt['form']>['fields'][number]
type FieldAnswer = Extract<AgentChatAnswer, { fields: unknown }>['fields'][number]

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`
}

/** Who an approval names: a summoned agent's own callsign, else the one main stamped, else the agent. */
function requesterOf(prompt: PendingPrompt, from?: string): string {
  const name = from ?? (prompt.callsign ? formatCallsign(prompt.callsign) : 'agent')
  return name === 'Magos' || name === 'agent' ? `The ${name}` : name
}

const ASKS: Record<ApprovalPrompt['request']['kind'], string> = {
  command: 'wants to run a command', file_edit: 'wants to change files', mcp: 'wants to call an MCP tool',
  permissions: 'wants more permissions', tool: 'wants to use a tool', other: 'wants your approval'
}

/** An approval's heading is short, since it never shrinks: who asks and for what kind of call. The call itself is in the notes, whole. */
function heading(prompt: PendingPrompt, from?: string): string {
  if (prompt.kind === 'question') return visibleText(from === undefined ? clip(prompt.title, 300) : `${from}: ${clip(prompt.title, 300)}`)
  return visibleText(`${requesterOf(prompt, from)} ${ASKS[prompt.request.kind]}${prompt.request.outsideSandbox ? ' outside the sandbox' : ''}`)
}

/** A new prompt owns new draft/flight state; a late old reply cannot touch its replacement. */
export function PendingPromptCard({ prompt, answer, from }: Props): JSX.Element | null {
  if (!prompt) return null
  return answer ? <Prompt key={prompt.id} prompt={prompt} answer={answer} from={from} /> : <ReadOnlyPrompt prompt={prompt} from={from} />
}

/** The prompt as the person would see it, without any way to answer it. */
function ReadOnlyPrompt({ prompt, from }: { prompt: PendingPrompt; from?: string }): JSX.Element {
  const title = heading(prompt, from)
  return (
    <section className="agent-prompt agent-prompt-readonly glass" role="region" aria-label={title}>
      <Progress prompt={prompt} />
      <h3>{title}</h3>
      <Notes prompt={prompt} />
    </section>
  )
}

function useAnswer(prompt: PendingPrompt, answer: NonNullable<Props['answer']>) {
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [closed, setClosed] = useState(false)
  async function submit(choice: Choice): Promise<void> {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setNotice(null)
    try {
      const result = await answer({ promptId: prompt.id, ...choice })
      if (result.ok || result.error.code === 'stale_prompt') {
        setClosed(true)
        setNotice(result.ok ? 'Answer sent.' : 'This prompt is no longer available.')
        return
      }
      setNotice(clip(result.error.message, 300))
    } catch {
      setNotice('The answer could not be sent. Please try again.')
    }
    locked.current = false
    setBusy(false)
  }
  return { busy, notice, closed, submit }
}

function Arbitration({ prompt }: { prompt: PendingPrompt }): JSX.Element | null {
  if (prompt.arbitration.state === 'deciding') return (
    <p className="agent-prompt-arbitration" role="status"><span className="agent-prompt-spinner" aria-hidden="true" />The Magos is deciding…</p>
  )
  return prompt.arbitration.state === 'escalated'
    ? <p className="agent-prompt-arbitration">The Magos asks you: {clip(prompt.arbitration.reason ?? '', 300)}</p>
    : null
}

/** `Question i of n` when the CLI asks several questions in sequence; nothing otherwise. */
function Progress({ prompt }: { prompt: PendingPrompt }): JSX.Element | null {
  const progress = prompt.kind === 'question' ? prompt.progress : undefined
  return progress ? <p className="agent-prompt-progress">Question {progress.index} of {progress.total}</p> : null
}

function Detail({ text }: { text: string }): JSX.Element | null {
  return text ? <p className="agent-prompt-detail">{visibleText(clip(text, 600))}</p> : null
}

function Tool({ prompt }: { prompt: PendingPrompt }): JSX.Element | null {
  return prompt.tool ? <p className="agent-prompt-tool">Tool: {visibleText(prompt.kind === 'approval' ? prompt.tool.name : clip(prompt.tool.name, 120))}</p> : null
}

/**
 * Everything an approval is for, uncut, with the agent's own words on it last. It scrolls, by keyboard too, while the
 * heading and the answers stay whole.
 */
function ApprovalNotes({ prompt, id }: { prompt: ApprovalPrompt; id?: string }): JSX.Element {
  const { text, missing } = prompt.request
  return (
    <>
      <div className="agent-prompt-body" id={id} role="group" aria-label="What is asked" tabIndex={0}>
        <Arbitration prompt={prompt} />
        <Tool prompt={prompt} />
        <p className="agent-prompt-request">{visibleText(text)}</p>
        {prompt.detail && <p className="agent-prompt-detail">{visibleText(prompt.detail)}</p>}
      </div>
      {missing > 0 && <p className="agent-prompt-missing" role="note">Incomplete: {missing.toLocaleString('en-US')} more characters of this request are not shown.</p>}
    </>
  )
}

/**
 * A single question's or read-only card's notes under its heading: its tool, detail and arbitration. They are the part
 * that scrolls when the docked card yields to the transcript's minimum height, so its answer stays whole.
 */
function Notes({ prompt, id }: { prompt: PendingPrompt; id?: string }): JSX.Element {
  if (prompt.kind === 'approval') return <ApprovalNotes prompt={prompt} id={id} />
  return <div className="agent-prompt-body"><Tool prompt={prompt} /><Detail text={prompt.detail} /><Arbitration prompt={prompt} /></div>
}

function Prompt({ prompt, answer, from }: { prompt: PendingPrompt; answer: NonNullable<Props['answer']>; from?: string }): JSX.Element {
  const { busy, notice, closed, submit } = useAnswer(prompt, answer)
  if (closed) return <p className="agent-prompt-notice" role="status">{notice}</p>
  const card = { prompt, title: heading(prompt, from), busy, notice, submit }
  const form = prompt.kind === 'question' ? prompt.form : undefined
  return form ? <FormCard {...card} fields={form.fields} /> : <ChoiceCard {...card} />
}

/** What every prompt card shows besides its answer controls, and how it answers. */
interface CardProps {
  prompt: PendingPrompt
  title: string
  busy: boolean
  notice: string | null
  submit: (choice: Choice) => Promise<void>
}

/** An approval or a question without a form: a button per approval option, a radio list, or DM-1034's multi-select card. */
function ChoiceCard({ prompt, title, busy, notice, submit }: CardProps): JSX.Element {
  const freeText = prompt.kind === 'question' ? prompt.options.find((option) => option.id === 'text') : undefined
  const choices = prompt.options.filter((option) => option !== freeText)
  const multi = prompt.kind === 'question' && prompt.multi === true
  const approval = prompt.kind === 'approval', notes = useId()
  const look = multi ? 'agent-prompt-multi-card glass-strong' : approval ? 'agent-prompt-approval glass' : 'glass'
  return (
    <section className={`agent-prompt ${look}`} role="alertdialog" aria-label={title} aria-describedby={approval ? notes : undefined} aria-busy={busy}>
      {multi ? <><Tool prompt={prompt} /><Arbitration prompt={prompt} /></> : <><Progress prompt={prompt} /><h3>{title}</h3><Notes prompt={prompt} id={notes} /></>}
      {notice && <p className="agent-prompt-error" role="alert">{notice}</p>}
      {multi
        ? <MultiChoice prompt={prompt} title={title} choices={choices} freeText={freeText} busy={busy} submit={submit} />
        : prompt.kind === 'question'
          ? <SingleChoice prompt={prompt} title={title} choices={choices} freeText={freeText} busy={busy} submit={submit} />
          : <ApprovalChoice choices={choices} busy={busy} submit={submit} />}
    </section>
  )
}

interface ChoiceProps {
  prompt: PendingPrompt
  choices: Option[]
  freeText: Option | undefined
  busy: boolean
  submit: (choice: Choice) => Promise<void>
}

/**
 * One click answers an approval: a button per option. Every Allow is locked with the note while desktop control is on,
 * in every chat including the owner's (GO-time choice 2); Deny stays available.
 */
function ApprovalChoice({ choices, busy, submit }: Pick<ChoiceProps, 'choices' | 'busy' | 'submit'>): JSX.Element {
  const lock = useDesktopLock()
  return (
    <>
      <div className="agent-prompt-options">
        {choices.map((option) => (
          <button className="btn" key={option.id} type="button" disabled={busy || (option.id !== 'deny' && lock !== null)}
            onClick={() => { void submit({ optionId: option.id }) }}>{clip(option.label, 120)}</button>
        ))}
      </div>
      <DesktopLockNote note={lock} />
    </>
  )
}

/**
 * A single question's options as a radio list and one Submit. Its free-text option, when offered, is the Other line
 * last, sent with its text verbatim; typing in the box picks it. A question that takes only text shows the box alone.
 */
function SingleChoice({ prompt, title, choices, freeText, busy, submit }: ChoiceProps & { title: string }): JSX.Element {
  const textOnly = choices.length === 0 && freeText !== undefined
  const [picked, setPicked] = useState<string | null>(textOnly ? freeText.id : null)
  const [text, setText] = useState('')
  const name = `prompt-${prompt.id}`
  const choice: Choice | null = picked === null ? null : picked === freeText?.id ? { optionId: picked, text } : { optionId: picked }
  return (
    <form className="agent-prompt-single" onSubmit={(event) => {
      event.preventDefault()
      if (choice) void submit(choice)
    }}>
      <fieldset disabled={busy} aria-label={title}>
        {textOnly
          ? <div className="agent-prompt-answer">
            <label htmlFor={`${name}-other`}>{clip(freeText.label, 120)}</label>
            <textarea className="input" id={`${name}-other`} value={text} maxLength={20_000} rows={2}
              onChange={(event) => setText(event.target.value)} />
          </div>
          : <OptionList type="radio" name={name} options={choices} checked={(id) => picked === id} change={(id) => setPicked(id)}
            other={freeText && <OtherRadio name={name} label={clip(freeText.label, 120)} checked={picked === freeText.id} text={text}
              pick={() => setPicked(freeText.id)} write={(value) => { setText(value); setPicked(freeText.id) }} />} />}
        <div className="agent-prompt-submit">
          <button className="btn btn-primary btn-sm" type="submit" disabled={choice === null}>Submit</button>
        </div>
      </fieldset>
    </form>
  )
}

/**
 * A checkbox per option and one Submit. Nonblank "Other" text counts as a choice: `text` joins the ids in option
 * order. The selection lives here, so it survives a failed answer and resets with the next prompt id.
 */
function MultiChoice({ prompt, title, choices, freeText, busy, submit }: ChoiceProps & { title: string }): JSX.Element {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [text, setText] = useState('')
  const withText = freeText !== undefined && text.trim() !== ''
  const optionIds = prompt.options.filter((option) => option === freeText ? withText : checked.has(option.id)).map((option) => option.id)
  function toggle(id: string, on: boolean): void {
    setChecked((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }
  return (
    <form className="agent-prompt-multi" onSubmit={(event) => {
      event.preventDefault()
      if (optionIds.length > 0) void submit(withText ? { optionIds, text } : { optionIds })
    }}>
      <fieldset disabled={busy}>
        <legend>{title}</legend>
        <Detail text={prompt.detail} />
        <OptionList type="checkbox" options={choices} checked={(id) => checked.has(id)} change={toggle}
          other={freeText && <div className="agent-prompt-other">
            <label htmlFor={`prompt-answer-${prompt.id}`}>{clip(freeText.label, 120)}</label>
            <textarea className="input" id={`prompt-answer-${prompt.id}`} value={text} maxLength={20_000} rows={2}
              onChange={(event) => setText(event.target.value)} />
          </div>} />
        <div className="agent-prompt-submit">
          {/* A multi question's progress shares the Submit row, leaving the docked card's height to its options. */}
          <Progress prompt={prompt} />
          <span className="agent-prompt-count" aria-live="polite">{optionIds.length} selected</span>
          <button className="btn btn-primary btn-sm" type="submit" disabled={optionIds.length === 0}>Submit</button>
        </div>
      </fieldset>
    </form>
  )
}

/**
 * A checkbox or radio group as a list: one line per option, its native input first, and the Other line (when offered)
 * last. Radios share `name`, so the arrow keys move within the group. The list scrolls inside the card when it
 * outgrows it.
 */
function OptionList({ type, name, options, checked, change, other }: {
  type: 'checkbox' | 'radio'; name?: string; options: Option[]; checked: (id: string) => boolean
  change: (id: string, on: boolean) => void; other?: JSX.Element | false
}): JSX.Element {
  return (
    <ul className="agent-prompt-choices agent-prompt-checklist" role="list">
      {options.map((option) => (
        <li key={option.id}>
          <OptionRow type={type} name={name} option={option} checked={checked(option.id)} onChange={(on) => change(option.id, on)} />
        </li>
      ))}
      {other && <li>{other}</li>}
    </ul>
  )
}

/** A radio list's Other line: its radio, then its answer box indented to the labels; typing in the box picks Other. */
function OtherRadio({ name, label, checked, text, pick, write }: {
  name: string; label: string; checked: boolean; text: string; pick: () => void; write: (text: string) => void
}): JSX.Element {
  return (
    <>
      <OptionRow type="radio" name={name} option={{ id: 'other', label }} checked={checked} onChange={pick} />
      <div className="agent-prompt-other">
        <textarea className="input" id={`${name}-other`} aria-label={`${label} answer`} value={text} maxLength={20_000} rows={1}
          onChange={(event) => write(event.target.value)} />
      </div>
    </>
  )
}

/** One option as a line: its checkbox or radio, the full label and a one-line description; the whole line toggles it. */
function OptionRow({ type, name, option, checked, onChange }: {
  type: 'checkbox' | 'radio'; name?: string; option: Option; checked: boolean; onChange: (checked: boolean) => void
}): JSX.Element {
  return (
    <label className="agent-prompt-check">
      <input type={type} name={name} checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="agent-prompt-check-text">
        <span className="agent-prompt-check-label">{clip(option.label, 300)}</span>
        {option.description && <span className="agent-prompt-check-description">{clip(option.description, 300)}</span>}
      </span>
    </label>
  )
}

/** One form field's input: its checked options, whether a single choice picked Other, and its free text. */
interface FieldDraft { chosen: ReadonlySet<string>; other: boolean; text: string }

/** The agent's defaults: `preselected` options checked (a single choice's first), the text at `defaultText`. */
function initialDraft(field: FormField): FieldDraft {
  const preselected = field.options.filter((option) => option.preselected).map((option) => option.id)
  return { chosen: new Set(field.multi ? preselected : preselected.slice(0, 1)), other: false, text: field.defaultText ?? '' }
}

/** Whether a field must be answered: as the agent says, else a radio group must and a checkbox group or text need not. */
function isRequired(field: FormField): boolean {
  return field.required ?? (field.text !== 'only' && !field.multi)
}

/**
 * A field's answer, or null while it has none. A text field answers unless it is required and blank, sending `text`
 * only once it differs from the default so an untouched one keeps the agent's.
 */
function fieldAnswer(field: FormField, draft: FieldDraft): FieldAnswer | null {
  if (field.text !== 'only') return choiceAnswer(field, draft)
  if (isRequired(field) && draft.text.trim() === '') return null
  return draft.text === (field.defaultText ?? '') ? { fieldId: field.id, optionIds: [] } : { fieldId: field.id, optionIds: [], text: draft.text }
}

/**
 * A choice field's answer, or null while it has none: options in option order, nonblank Other text as one more pick
 * (a single choice's only when Other is chosen; its draft never holds more than one pick). An optional field may also
 * go empty (a single choice only while Other is not chosen); a required one needs a pick.
 */
function choiceAnswer(field: FormField, draft: FieldDraft): FieldAnswer | null {
  const written = field.text === 'other' && draft.text.trim() !== '' && (field.multi || draft.other)
  const optionIds = field.options.filter((option) => !draft.other && draft.chosen.has(option.id)).map((option) => option.id)
  if (optionIds.length === 0 && !written) return isRequired(field) || draft.other ? null : { fieldId: field.id, optionIds }
  return written ? { fieldId: field.id, optionIds, text: draft.text } : { fieldId: field.id, optionIds }
}

type FormProps = CardProps & { fields: FormField[] }

/** A form prompt's card: its heading, tool, detail, arbitration and error above the one form. */
function FormCard({ prompt, fields, title, busy, notice, submit }: FormProps): JSX.Element {
  return (
    <section className="agent-prompt agent-prompt-form-card glass-strong" role="alertdialog" aria-label={title} aria-busy={busy}>
      {/* A one-question form's legend already asks it; the heading would only repeat it. */}
      {(fields.length > 1 || fields[0].title !== prompt.title) && <h3>{title}</h3>}
      <Tool prompt={prompt} />
      <Detail text={prompt.detail} />
      <Arbitration prompt={prompt} />
      {notice && <p className="agent-prompt-error" role="alert">{notice}</p>}
      <FormChoice prompt={prompt} fields={fields} busy={busy} submit={submit} />
    </section>
  )
}

/**
 * Every question of one ask at once, each a fieldset with its question as legend, and one Submit sending every field.
 * Submit waits until each field has an answer (a default counts). The drafts live here, so they survive a failed
 * answer and reset only with the next prompt id.
 */
function FormChoice({ prompt, fields, busy, submit }: Omit<FormProps, 'title' | 'notice'>): JSX.Element {
  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>(() => Object.fromEntries(fields.map((field) => [field.id, initialDraft(field)])))
  const answers = fields.map((field) => fieldAnswer(field, drafts[field.id]))
  const answered = answers.filter((entry) => entry !== null)
  const complete = answered.length === answers.length
  function update(fieldId: string, change: (draft: FieldDraft) => Partial<FieldDraft>): void {
    setDrafts((current) => ({ ...current, [fieldId]: { ...current[fieldId], ...change(current[fieldId]) } }))
  }
  return (
    <form className="agent-prompt-form" onSubmit={(event) => {
      event.preventDefault()
      if (complete) void submit({ fields: answered })
    }}>
      <div className="agent-prompt-fields">
        {fields.map((field) => (
          <FormFieldset key={field.id} name={`prompt-${prompt.id}-${field.id}`} field={field} draft={drafts[field.id]} busy={busy}
            update={(change) => update(field.id, change)} />
        ))}
      </div>
      <div className="agent-prompt-submit">
        <span className="agent-prompt-count" aria-live="polite">{answered.length} of {answers.length} answered</span>
        <button className="btn btn-primary btn-sm" type="submit" disabled={busy || !complete}>Submit</button>
      </div>
    </form>
  )
}

/** A checkbox draft with `optionId` checked or not. */
function toggled(draft: FieldDraft, optionId: string, on: boolean): Partial<FieldDraft> {
  const chosen = new Set(draft.chosen)
  if (on) chosen.add(optionId)
  else chosen.delete(optionId)
  return { chosen }
}

/**
 * One question: a text box for a text field, else its options as a list of checkboxes (multi, with its Other box last)
 * or radios (single, with an Other radio and its box last where it takes free text); typing a single choice's Other
 * answer picks Other.
 */
function FormFieldset({ name, field, draft, busy, update }: {
  name: string; field: FormField; draft: FieldDraft; busy: boolean; update: (change: (draft: FieldDraft) => Partial<FieldDraft>) => void
}): JSX.Element {
  return (
    <fieldset className="agent-prompt-field" disabled={busy}>
      <legend>{clip(field.title, 300)}{!isRequired(field) && <span className="agent-prompt-optional"> (optional)</span>}</legend>
      {field.text === 'only'
        ? <textarea className="input" aria-label={clip(field.title, 300)} value={draft.text} maxLength={20_000} rows={1}
          onChange={(event) => update(() => ({ text: event.target.value }))} />
        : field.multi
          ? <OptionList type="checkbox" options={field.options} checked={(id) => draft.chosen.has(id)} change={(id, on) => update((current) => toggled(current, id, on))}
            other={field.text === 'other' && <div className="agent-prompt-other">
              <label htmlFor={`${name}-other`}>Other</label>
              <textarea className="input" id={`${name}-other`} value={draft.text} maxLength={20_000} rows={1}
                onChange={(event) => update(() => ({ text: event.target.value }))} />
            </div>} />
          : <OptionList type="radio" name={name} options={field.options} checked={(id) => !draft.other && draft.chosen.has(id)}
            change={(id) => update(() => ({ chosen: new Set([id]), other: false }))}
            other={field.text === 'other' && <OtherRadio name={name} label="Other" checked={draft.other} text={draft.text}
              pick={() => update(() => ({ chosen: new Set(), other: true }))}
              write={(text) => update(() => ({ text, chosen: new Set(), other: true }))} />} />}
    </fieldset>
  )
}
