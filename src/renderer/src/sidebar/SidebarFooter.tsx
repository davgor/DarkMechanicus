import { Notifications } from './Notifications'
import { useState } from 'react'
import type { ReactNode } from 'react'
import type { StorageStatusView } from '../../../shared/domain/views'
import { Button } from '../components/Button'
import { Icon } from '../components/Icon'
import { Menu } from '../components/Menu'
import { ariaKeyShortcut, chordLabel } from '../../../shared/keyboard/chords'
import { useCommandKeys, useKeymap } from '../keyboard/KeyboardProvider'
import { useGithub } from '../github/GithubAccount'
import { PrivateText } from '../privacy/PrivateText'
import { isCovered, usePrivateVersion } from '../privacy/privateState'
import { branchWarning, mcpFooterLine, storageFooterLine } from './footerStatus'

interface SidebarFooterProps {
  status: StorageStatusView | null
  /** True when the selected folder is initialized, i.e. there is something to flush and to measure. */
  folderReady: boolean
  busy: { flush: boolean; reconcile: boolean }
  /** The selected folder's Metrics dashboard is open: its link is the current page. */
  metricsOpen: boolean
  onOpenMetrics(): void
  /** The app Settings screen is open: its link is the current page. */
  settingsOpen: boolean
  onOpenSettings(): void
  onFlush(): void
  onReconcile(): void
  children?: ReactNode
}

const GITHUB_APPLICATIONS_URL = 'https://github.com/settings/applications'

/** The GitHub account: Sign in to GitHub while signed out, `@login` with an account menu while signed in. */
function GithubLine(): JSX.Element | null {
  const { account, loaded, openSignIn, signOut } = useGithub()
  const [menuOpen, setMenuOpen] = useState(false)
  usePrivateVersion()
  if (!loaded) {
    return null
  }
  return (
    <div className="footer-line">
      <Icon name="github" size={15} />
      {account === null ? (
        <Button size="sm" onClick={openSignIn}>
          Sign in to GitHub
        </Button>
      ) : (
        <>
          <span className="footer-text footer-grow" title={isCovered(account.login, 'user') ? undefined : account.name ?? account.login}>
            @<PrivateText kind="user">{account.login}</PrivateText>
          </span>
          <Menu
            label="GitHub account"
            open={menuOpen}
            onOpenChange={setMenuOpen}
            items={[
              { id: 'sign-out', label: 'Sign out', onSelect: signOut },
              { id: 'manage', label: 'Manage access on GitHub', onSelect: () => void window.dm.openExternal(GITHUB_APPLICATIONS_URL) }
            ]}
          />
        </>
      )}
    </div>
  )
}

/** MCP connection, the Metrics dashboard link, export/commit state with Flush, and the branch-changed warning with Reconcile. */
export function SidebarFooter(props: SidebarFooterProps): JSX.Element {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("footer-collapsed") === "true")
  const mcp = mcpFooterLine(props.status)
  const storage = storageFooterLine(props.status)
  const warning = branchWarning(props.status)
  return (
    <footer className="sidebar-footer">
      <FooterToggle collapsed={collapsed} setCollapsed={setCollapsed} />
      {!collapsed && <>
      <div className="footer-line">
        <Icon name="plug" size={15} />
        <span className="footer-key">MCP</span>
        <span className={`footer-text tone-${mcp.tone}`}>{mcp.text}</span>
      </div>
      {props.folderReady ? (
        <div className="footer-line">
          <Icon name="chart" size={15} />
          <button type="button" className="footer-link" aria-current={props.metricsOpen ? 'page' : undefined} onClick={props.onOpenMetrics}>
            Metrics
          </button>
        </div>
      ) : null}
      <div className="footer-line">
        <Icon name="export" size={15} />
        <span className={`footer-text footer-grow tone-${storage.tone}`} title={storage.title}>
          {storage.text}
        </span>
        {props.folderReady ? (
          <Button size="sm" busy={props.busy.flush} onClick={props.onFlush}>
            Flush
          </Button>
        ) : null}
      </div>
      <SettingsLink open={props.settingsOpen} onOpen={props.onOpenSettings} />
      <Notifications />
      <GithubLine />
      <BranchWarning warning={warning} props={props} />
      {props.children}
      </>}
    </footer>
  )
}

/** The Settings link, with the installed keys of its command in its tooltip and for assistive technology. */
function SettingsLink({ open, onOpen }: { open: boolean; onOpen(): void }): JSX.Element {
  const { system } = useKeymap()
  const keys = useCommandKeys('settings.open')
  const hint = keys.length === 0 ? {} : {
    title: `Settings (${keys.map((chord) => chordLabel(chord, system)).join(' or ')})`,
    'aria-keyshortcuts': keys.map(ariaKeyShortcut).join(' ')
  }
  return (
    <div className="footer-line">
      <Icon name="settings" size={15} />
      <button type="button" className="footer-link" aria-current={open ? 'page' : undefined} {...hint} onClick={onOpen}>
        Settings
      </button>
    </div>
  )
}

function FooterToggle({ collapsed, setCollapsed }: { collapsed: boolean; setCollapsed(value: boolean): void }) {
  const label = collapsed ? 'Expand footer' : 'Collapse footer'
  return (
    <button
      type="button"
      className="folder-chevron footer-toggle"
      aria-label={label}
      title={label}
      aria-expanded={!collapsed}
      onClick={() => {
        localStorage.setItem('footer-collapsed', String(!collapsed))
        setCollapsed(!collapsed)
      }}
    >
      <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={14} />
    </button>
  )
}

function BranchWarning({ warning, props }: { warning: ReturnType<typeof branchWarning>; props: SidebarFooterProps }) {
  return warning === null ? null : (
        <div className="footer-warning">
          <div className="footer-warning-text">
            <Icon name="warning" size={15} />
            <span>{warning}</span>
          </div>
          <Button size="sm" busy={props.busy.reconcile} onClick={props.onReconcile}>
            Reconcile
          </Button>
        </div>
      )
}
