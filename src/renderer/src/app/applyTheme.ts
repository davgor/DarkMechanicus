/**
 * Puts the worn theme on `<html>`: `data-theme='light'` for a light base, and each token of an own theme as a custom
 * property on the element, which beats both token blocks of styles.css. They go through CSSOM because the production CSP
 * (`style-src 'self'`) refuses an injected `<style>`. It also ends `data-appearance='pending'`, under which index.html
 * starts and nothing is painted (styles.css), so the first thing painted is already in the saved theme.
 */
import { wornTheme, type AppearanceSettings } from '../../../shared/desktop/appearanceSettings'
import { BASE_TOKENS } from '../../../shared/desktop/baseTokens'
import { deriveTheme } from '../../../shared/desktop/themeDerivation'

export function applyTheme(root: HTMLElement, appearance: Pick<AppearanceSettings, 'theme' | 'ownThemes'>): void {
  const { base, own } = wornTheme(appearance)
  if (own === undefined) {
    for (const token of Object.keys(BASE_TOKENS[base])) root.style.removeProperty(token)
  } else {
    // Every own theme sets the same tokens, so one replaces another without clearing it first.
    for (const [token, value] of Object.entries(deriveTheme(own).tokens)) root.style.setProperty(token, value)
  }
  if (base === 'light') root.dataset.theme = 'light'
  else delete root.dataset.theme
  delete root.dataset.appearance
}
