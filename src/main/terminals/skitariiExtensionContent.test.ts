import { readFileSync, readdirSync } from 'node:fs'
import Ajv from 'ajv'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const extension = new URL('../../../resources/skitarii/extension/', import.meta.url)
const agentsDir = new URL('agents/', extension)
const skillsDir = new URL('skills/', extension)

function frontmatter(url: URL): { name: string; description: string; [key: string]: unknown } {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(readFileSync(url, 'utf8'))
  if (!header) throw new Error(`Missing frontmatter: ${url.pathname}`)
  const data = parse(header[1]!)
  expect(data?.name, url.pathname).toMatch(/^[a-z][a-z0-9-]*$/)
  expect(data?.description, url.pathname).toMatch(/\S/)
  return data
}

const brief = {
  subject: 'Desk lantern',
  intendedUse: 'A non-interactive desk prop',
  style: 'Chunky geometric silhouette with broad bevels',
  references: ['Original geometric design; no third-party references'],
  scale: { widthM: 0.18, heightM: 0.3, depthM: 0.18 },
  triangleBudget: 2000,
  materialNotes: 'Brushed bronze and frosted glass',
  colourNotes: 'Warm bronze housing, pale amber glass',
  requiredViews: ['front', 'three-quarter', 'side'],
  deliverableFormat: 'GLB',
  licenceConstraints: 'Original work only'
}

describe('bundled Skitarii extension content', () => {
  it('ships unique task agents and skills with valid autoload targets and no person-facing Artis tools', () => {
    const agents = readdirSync(agentsDir).filter((file) => file.endsWith('.md') && file !== 'README.md')
      .map((file) => frontmatter(new URL(file, agentsDir)))
    const skills = readdirSync(skillsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
      .map((entry) => frontmatter(new URL(`${entry.name}/SKILL.md`, skillsDir)))
    const skillNames = skills.map(({ name }) => name)
    const names = [...agents.map(({ name }) => name), ...skillNames]
    expect(new Set(names).size).toBe(names.length)
    expect(skillNames).toContain('artis-brief')
    for (const agent of agents) {
      const autoload = agent['autoload-skills'] ?? agent.autoloadSkills ?? []
      expect(Array.isArray(autoload), agent.name).toBe(true)
      for (const name of autoload as string[]) expect(skillNames, agent.name).toContain(name)
    }
    const artis = agents.find(({ name }) => name === 'skitarii-artis')
    expect(artis?.['autoload-skills']).toEqual(expect.arrayContaining(['artis-brief', 'artis-concepts']))
    expect(artis?.tools).toEqual(expect.arrayContaining(['read', 'write']))
    for (const tool of ['ask', 'ask_human', 'wait_for_human', 'contact_waiting_human', 'dm_call', 'bash', 'eval']) {
      expect(artis?.tools).not.toContain(tool)
    }
  })

  it('accepts a complete brief and names the missing triangleBudget in an incomplete one', () => {
    const schema = JSON.parse(readFileSync(new URL('artis-brief/brief.schema.json', skillsDir), 'utf8'))
    const validate = new Ajv().compile(schema)
    expect(validate(brief), JSON.stringify(validate.errors)).toBe(true)
    const { triangleBudget: _, ...incomplete } = brief
    expect(validate(incomplete)).toBe(false)
    expect(validate.errors).toContainEqual(expect.objectContaining({
      keyword: 'required',
      params: { missingProperty: 'triangleBudget' }
    }))
  })
})
