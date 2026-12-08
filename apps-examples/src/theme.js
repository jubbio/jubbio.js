const colors = {
  background: '--app-bg', surface: '--app-surface', elevated: '--app-elevated', text: '--app-text',
  muted: '--app-muted', border: '--app-border', accent: '--app-accent', accentText: '--app-accent-text',
}
export function applyAppTheme(context) {
  const root = document.documentElement
  root.dataset.appTheme = context.theme === 'light' ? 'light' : 'dark'
  for (const [key, variable] of Object.entries(colors)) {
    const value = context.themeColors?.[key]
    if (typeof value === 'string' && value.length <= 256 && CSS.supports('color', value)) root.style.setProperty(variable, value)
    else root.style.removeProperty(variable)
  }
}
