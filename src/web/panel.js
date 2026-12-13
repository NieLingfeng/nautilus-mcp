import fs from 'node:fs'
export const PANEL_HTML = fs.readFileSync(new URL('./panel.html', import.meta.url), 'utf8')
