import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import { get } from './settings'

export const BASE_W = 240
export const BASE_H = 262
export const DOT_WINDOW = 30

export function preloadPath(): string {
  return join(__dirname, '../preload/index.js')
}

export function loadPage(win: BrowserWindow, page: string): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void win.loadURL(`${devUrl}/${page}/index.html`)
  else void win.loadFile(join(__dirname, `../renderer/${page}/index.html`))
}

export function maxArea(): number {
  const d = screen.getPrimaryDisplay()
  return d.bounds.width * d.bounds.height * 0.05
}

export function chibiSize(): { width: number; height: number } {
  const scale = Number(get('character.scale')) || 1
  let width = Math.round(BASE_W * scale)
  let height = Math.round(BASE_H * scale)
  const limit = maxArea()
  if (width * height > limit) {
    const k = Math.sqrt(limit / (width * height))
    width = Math.floor(width * k)
    height = Math.floor(height * k)
  }
  while (width * height > limit) {
    width -= 1
    height = Math.floor((width * BASE_H) / BASE_W)
  }
  return { width, height }
}

export function clampToDisplay(x: number, y: number, width: number, height: number): { x: number; y: number } {
  const center = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
  const d = screen.getDisplayNearestPoint(center).workArea
  const minX = d.x - Math.round(width * 0.35)
  const maxX = d.x + d.width - Math.round(width * 0.65)
  const minY = d.y - Math.round(height * 0.2)
  const maxY = d.y + d.height - Math.round(height * 0.6)
  return {
    x: Math.min(Math.max(x, minX), maxX),
    y: Math.min(Math.max(y, minY), maxY)
  }
}

export function defaultChibiPos(width: number, height: number): { x: number; y: number } {
  const d = screen.getPrimaryDisplay().workArea
  return { x: d.x + d.width - width - 24, y: d.y + d.height - height - 8 }
}

export function pointPos(): { x: number; y: number } {
  const corner = String(get('presence.corner') || 'top-right')
  const d = screen.getPrimaryDisplay().workArea
  const margin = 4
  const size = DOT_WINDOW
  switch (corner) {
    case 'top-left':
      return { x: d.x + margin, y: d.y + margin }
    case 'bottom-left':
      return { x: d.x + margin, y: d.y + d.height - size - margin }
    case 'bottom-right':
      return { x: d.x + d.width - size - margin, y: d.y + d.height - size - margin }
    case 'top-right':
    default:
      return { x: d.x + d.width - size - margin, y: d.y + margin }
  }
}

export function menuPos(menuWidth: number, menuHeight: number): { x: number; y: number } {
  const p = pointPos()
  const d = screen.getPrimaryDisplay().workArea
  const corner = String(get('presence.corner') || 'top-right')
  let x = corner.includes('right') ? p.x + DOT_WINDOW - menuWidth : p.x
  let y = corner.includes('top') ? p.y + DOT_WINDOW + 6 : p.y - menuHeight - 6
  x = Math.min(Math.max(x, d.x + 8), d.x + d.width - menuWidth - 8)
  y = Math.min(Math.max(y, d.y + 8), d.y + d.height - menuHeight - 8)
  return { x, y }
}
