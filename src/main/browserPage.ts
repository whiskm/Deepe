/**
 * Скрипт браузера Дипи, который выполняется на странице в изолированном мире (Page.createIsolatedWorld).
 * Скрипты сайта не видят его переменных и не могут подменить его функции; DOM у них общий.
 *
 * globalThis.__deepe:
 * - list(filter, offset, limit): видимые элементы, с которыми можно что-то сделать, с номерами; номера запоминаются;
 * - point(i, keep): прокрутить элемент №i к середине окна (keep: только если он за краем) и вернуть точку клика, или чем он закрыт;
 * - reveal(i, scroll), textPoint(needle): цель перетаскивания, элемент №i или видимый текст, без проверки перекрытия;
 * - focus(i, clear), value(i), choose(i, option): поле ввода, его значение, вариант в списке select;
 * - text(), settle(quiet, max), scrollInfo(), fingerprint(), at(x, y), jsClick(i), center(i).
 *
 * Элемент, который сайт перерисовал (React заменил узел), ищется заново по виду и подписи;
 * если таких несколько или ни одного, номер считается устаревшим.
 */
export const PAGE_SCRIPT = String.raw`(() => {
  if (globalThis.__deepe) return 'ok'
  const MAX = 500
  const ROLES = {
    button: 'кнопка', link: 'ссылка', checkbox: 'флажок', switch: 'флажок', radio: 'переключатель', tab: 'вкладка',
    menuitem: 'пункт меню', menuitemcheckbox: 'пункт меню', menuitemradio: 'пункт меню', option: 'вариант',
    combobox: 'поле', textbox: 'поле', searchbox: 'поле', spinbutton: 'поле', slider: 'ползунок', treeitem: 'пункт', gridcell: 'ячейка'
  }
  const TEXT_TYPES = ['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']
  const S = { items: null }

  const clean = (s, n) => {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
    const max = n || 80
    return t.length > max ? t.slice(0, max - 1) + '…' : t
  }
  const roleOf = (el) => (el.getAttribute('role') || '').toLowerCase().split(' ')[0]
  const isText = (el) => el.localName === 'textarea' || (el.localName === 'input' && TEXT_TYPES.includes((el.getAttribute('type') || '').toLowerCase()))

  function candidate(el) {
    const tag = el.localName
    const role = roleOf(el)
    if (tag === 'a') return el.hasAttribute('href') || el.hasAttribute('onclick') || !!ROLES[role]
    if (tag === 'button' || tag === 'select' || tag === 'textarea' || tag === 'summary') return true
    if (tag === 'input') return el.type !== 'hidden'
    if (el.isContentEditable) return !(el.parentElement && el.parentElement.isContentEditable)
    if (ROLES[role]) return true
    if (el.hasAttribute('onclick')) return true
    if (el.getAttribute('draggable') === 'true' && tag !== 'body' && tag !== 'html') return true
    const ti = el.getAttribute('tabindex')
    // tabindex у больших контейнеров (диалог, main) не кнопка: только короткие подписи
    return ti !== null && ti !== '-1' && tag !== 'body' && tag !== 'html' && clean(el.innerText, 200).length <= 80
  }

  function shown(el) {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return false
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const doc = el.ownerDocument.documentElement
    // меню за левым краем и блоки далеко правее страницы не видны
    if (r.right <= 0 || r.left >= Math.max(doc.scrollWidth, innerWidth)) return false
    if (r.bottom + el.ownerDocument.defaultView.scrollY <= 0) return false
    return true
  }

  function kindOf(el) {
    const tag = el.localName
    const role = roleOf(el)
    if (tag === 'input') {
      const t = (el.getAttribute('type') || '').toLowerCase()
      if (t === 'checkbox') return 'флажок'
      if (t === 'radio') return 'переключатель'
      if (t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return 'кнопка'
      if (t === 'file') return 'выбор файла'
      if (t === 'range') return 'ползунок'
      if (!TEXT_TYPES.includes(t)) return 'поле ' + t
      return 'поле'
    }
    if (tag === 'select') return 'список'
    if (tag === 'textarea' || el.isContentEditable) return 'поле'
    if (ROLES[role]) return ROLES[role]
    if (tag === 'a') return 'ссылка'
    if (tag === 'summary') return 'раскрыть'
    if (el.getAttribute('draggable') === 'true' && !el.hasAttribute('onclick')) return 'перетаскиваемый элемент'
    return 'кнопка'
  }

  function labelOf(el) {
    const aria = el.getAttribute('aria-label')
    if (aria && aria.trim()) return clean(aria)
    const by = el.getAttribute('aria-labelledby')
    if (by) {
      const t = by.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)).filter(Boolean).map((n) => n.innerText || n.textContent).join(' ')
      if (clean(t)) return clean(t)
    }
    if (el.labels && el.labels.length > 0) {
      const t = clean(el.labels[0].innerText || el.labels[0].textContent)
      if (t) return t
    }
    const tag = el.localName
    const type = (el.getAttribute('type') || '').toLowerCase()
    if (tag === 'input' && (type === 'submit' || type === 'button' || type === 'reset')) return clean(el.value)
    // у поля ввода текст внутри это его значение, а не подпись
    if (!isText(el) && !el.isContentEditable && tag !== 'select') {
      const own = clean(el.innerText)
      if (own) return own
    }
    for (const a of ['placeholder', 'aria-placeholder', 'data-placeholder', 'title', 'alt', 'name']) {
      const v = el.getAttribute(a)
      if (v && v.trim()) return clean(v)
    }
    const img = el.querySelector && el.querySelector('img[alt], [aria-label], [title]')
    if (img) {
      const v = img.getAttribute('alt') || img.getAttribute('aria-label') || img.getAttribute('title')
      if (v && v.trim()) return clean(v)
    }
    return ''
  }

  function stateOf(el, field) {
    const f = field || el
    const tag = f.localName
    const role = roleOf(f)
    const type = (f.getAttribute('type') || '').toLowerCase()
    const out = {}
    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) out.checked = f.checked
    else if (['checkbox', 'switch', 'radio', 'menuitemcheckbox', 'menuitemradio'].includes(role)) out.checked = f.getAttribute('aria-checked') === 'true'
    if ((role === 'tab' || role === 'option' || role === 'treeitem') && f.getAttribute('aria-selected') === 'true') out.selected = true
    if (f.hasAttribute('aria-expanded')) out.expanded = f.getAttribute('aria-expanded') === 'true'
    if (tag === 'select') {
      const o = f.selectedOptions && f.selectedOptions[0]
      out.value = o ? clean(o.text, 60) : ''
    } else if (isText(f)) {
      out.value = type === 'password' ? (f.value ? '•'.repeat(Math.min(f.value.length, 8)) : '') : clean(f.value, 60)
    } else if (f.isContentEditable) {
      out.value = clean(f.innerText, 60)
    }
    if (f.disabled || f.getAttribute('aria-disabled') === 'true') out.disabled = true
    return out
  }

  function hrefOf(a) {
    if (a.localName !== 'a' || !a.href) return ''
    try {
      const u = new URL(a.href)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return u.protocol === 'mailto:' ? clean(a.href, 50) : ''
      if (u.host === location.host) {
        if (u.pathname === location.pathname && u.search === location.search) return u.hash ? clean(u.hash, 50) : ''
        return clean(u.pathname + u.search, 50)
      }
      return clean(u.host + (u.pathname === '/' ? '' : u.pathname), 50)
    } catch (e) {
      return ''
    }
  }

  /** Положение элемента в окне верхней страницы: со сдвигом фреймов своего сайта. */
  function absRect(el) {
    const rects = el.getClientRects()
    const r = rects.length > 0 ? rects[0] : el.getBoundingClientRect()
    let x = r.left
    let y = r.top
    let w = el.ownerDocument.defaultView
    while (w && w.frameElement) {
      const f = w.frameElement
      const fr = f.getBoundingClientRect()
      x += fr.left + f.clientLeft
      y += fr.top + f.clientTop
      w = w.parent
    }
    return { x, y, w: r.width, h: r.height }
  }

  function whereOf(el) {
    const r = absRect(el)
    if (r.y >= innerHeight) return 'ниже'
    if (r.y + r.h <= 0) return 'выше'
    return ''
  }

  function frameHost(f) {
    try {
      return new URL(f.src, location.href).host
    } catch (e) {
      return ''
    }
  }

  function scan() {
    const items = []
    const frames = []
    const walk = (root, depth) => {
      for (const el of root.querySelectorAll('*')) {
        if (items.length >= MAX) return
        if (el.shadowRoot) walk(el.shadowRoot, depth)
        const tag = el.localName
        if (tag === 'iframe' || tag === 'frame') {
          let doc = null
          try {
            doc = el.contentDocument
          } catch (e) {
            doc = null
          }
          if (doc && doc.documentElement && depth < 3) walk(doc, depth + 1)
          else if (shown(el)) {
            const r = absRect(el)
            if (r.w > 20 && r.h > 20) frames.push({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h), host: frameHost(el), title: clean(el.title || el.name, 40) })
          }
          continue
        }
        if (!candidate(el)) continue
        let target = el
        let field = null
        if (!shown(el)) {
          // флажок спрятан под своей подписью (свой рисунок вместо стандартного): нажимается подпись
          const type = (el.getAttribute('type') || '').toLowerCase()
          if (tag === 'input' && (type === 'checkbox' || type === 'radio') && el.labels && el.labels[0] && shown(el.labels[0])) {
            target = el.labels[0]
            field = el
          } else continue
        }
        items.push({ target, field, kind: kindOf(el), label: labelOf(el) })
      }
    }
    walk(document, 0)
    return { items, frames }
  }

  function scrollInfo() {
    const doc = document.documentElement
    return { y: Math.round(scrollY), h: innerHeight, total: Math.max(doc ? doc.scrollHeight : 0, document.body ? document.body.scrollHeight : 0) }
  }

  function list(filter, offset, limit) {
    const { items, frames } = scan()
    S.items = items
    const q = clean(filter, 200).toLowerCase()
    const rows = []
    let matched = 0
    items.forEach((it, i) => {
      const st = stateOf(it.target, it.field)
      const href = hrefOf(it.target)
      if (q) {
        const hay = (it.kind + ' ' + it.label + ' ' + (st.value || '') + ' ' + href).toLowerCase()
        if (!hay.includes(q)) return
      }
      matched += 1
      if (matched <= offset || rows.length >= limit) return
      rows.push(Object.assign({ n: i + 1, kind: it.kind, label: it.label, href, where: whereOf(it.target) }, st))
    })
    return { title: document.title, url: location.href, total: items.length, matched, rows, frames, scroll: scrollInfo() }
  }

  function pick(i) {
    if (!S.items) return { error: 'nolist' }
    const it = S.items[i - 1]
    if (!it) return { error: 'range', total: S.items.length }
    if (it.target.isConnected && (!it.field || it.field.isConnected)) return { it }
    const again = scan().items.filter((x) => x.kind === it.kind && x.label === it.label)
    if (again.length !== 1) return { error: 'stale', count: again.length, kind: it.kind, label: it.label }
    it.target = again[0].target
    it.field = again[0].field
    return { it, moved: true }
  }

  /** Номер элемента из списка, внутри которого узел (самый глубокий). */
  function numberOf(node) {
    if (!S.items) return 0
    let best = 0
    let bestEl = null
    S.items.forEach((it, i) => {
      if (it.target === node || it.target.contains(node)) {
        if (!bestEl || bestEl.contains(it.target)) {
          best = i + 1
          bestEl = it.target
        }
      }
    })
    return best
  }

  function describe(node) {
    if (!node) return { text: 'ничто' }
    const n = numberOf(node)
    if (n) {
      const it = S.items[n - 1]
      return { text: '№' + n + ' ' + it.kind + (it.label ? ' «' + it.label + '»' : ''), n }
    }
    // перекрытие (баннер cookies, окно): ближайший предок с текстом и кнопки внутри него
    let box = node
    for (let k = 0; k < 6 && box.parentElement && !clean(box.innerText); k++) box = box.parentElement
    const inside = []
    if (S.items) {
      S.items.forEach((it, i) => {
        if (inside.length < 4 && box.contains(it.target)) inside.push('№' + (i + 1) + ' ' + it.kind + (it.label ? ' «' + clean(it.label, 30) + '»' : ''))
      })
    }
    const text = clean(box.innerText, 60)
    return { text: (text ? 'блок «' + text + '»' : 'элемент <' + node.localName + '>'), inside }
  }

  /** Центр элемента вне окна: его надо прокрутить, чтобы навести мышь. */
  function outside(el) {
    const a = absRect(el)
    const cx = a.x + a.w / 2
    const cy = a.y + a.h / 2
    return cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight
  }

  function point(i, keep) {
    const p = pick(i)
    if (p.error) return p
    const it = p.it
    const el = it.target
    if (!keep || outside(el)) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const rects = el.getClientRects()
    const r = rects.length > 0 ? rects[0] : el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return { error: 'hidden', kind: it.kind, label: it.label }
    const lx = r.left + r.width / 2
    const ly = r.top + r.height / 2
    const root = el.getRootNode()
    const hit = (root.elementFromPoint ? root : el.ownerDocument).elementFromPoint(lx, ly)
    if (!hit) return { error: 'offscreen', kind: it.kind, label: it.label }
    const ok = hit === el || el.contains(hit) || hit.contains(el) || (it.field && it.field === hit) ||
      (el.labels && Array.from(el.labels).some((l) => l.contains(hit)))
    if (!ok) return Object.assign({ error: 'covered', kind: it.kind, label: it.label }, { by: describe(hit) })
    const a = absRect(el)
    return { x: a.x + Math.min(a.w, r.width) / 2, y: a.y + Math.min(a.h, r.height) / 2, kind: it.kind, label: it.label, moved: !!p.moved }
  }

  function center(i) {
    const p = pick(i)
    if (p.error) return p
    const a = absRect(p.it.target)
    return { x: a.x + a.w / 2, y: a.y + a.h / 2, kind: p.it.kind, label: p.it.label }
  }

  /** Цель перетаскивания №i: центр без проверки перекрытия (над целью будет сам перетаскиваемый элемент). */
  function reveal(i, scroll) {
    const p = pick(i)
    if (p.error) return p
    const el = p.it.target
    const moved = scroll && outside(el)
    if (moved) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const a = absRect(el)
    if (a.w < 1 || a.h < 1) return { error: 'hidden', kind: p.it.kind, label: p.it.label }
    return { x: a.x + a.w / 2, y: a.y + a.h / 2, kind: p.it.kind, label: p.it.label, scrolled: moved }
  }

  /**
   * Точка видимого текста needle (колонка доски, зона загрузки: такие цели не попадают в список).
   * Сначала узлы, где текст целиком равен needle, потом узлы, где он есть. Найдено несколько: ошибка many с примерами.
   */
  function textPoint(needle) {
    const want = clean(needle, 200).toLowerCase()
    if (!want || !document.body) return { error: 'notfound' }
    const exact = []
    const part = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n && exact.length + part.length < 50; n = walker.nextNode()) {
      const t = clean(n.nodeValue, 400).toLowerCase()
      const el = n.parentElement
      if (!t.includes(want) || !el || ['script', 'style', 'noscript', 'template'].includes(el.localName) || !shown(el)) continue
      if (t === want) exact.push(n)
      else part.push(n)
    }
    const found = exact.length > 0 ? exact : part
    if (found.length === 0) return { error: 'notfound' }
    if (found.length > 1) return { error: 'many', count: found.length, samples: found.slice(0, 5).map((n) => clean(n.parentElement.innerText, 60)) }
    const el = found[0].parentElement
    const moved = outside(el)
    if (moved) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const range = document.createRange()
    range.selectNodeContents(found[0])
    const r = range.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return { error: 'hidden' }
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: clean(found[0].nodeValue, 60), scrolled: moved }
  }

  function jsClick(i) {
    const p = pick(i)
    if (p.error) return p
    p.it.target.click()
    return { kind: p.it.kind, label: p.it.label }
  }

  function deepActive(doc) {
    let a = doc.activeElement
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement
    return a
  }

  function focus(i, clear) {
    const p = pick(i)
    if (p.error) return p
    const it = p.it
    const el = it.field || it.target
    if (!isText(el) && !el.isContentEditable) return { error: 'notext', kind: it.kind, label: it.label }
    if (el.disabled || el.readOnly) return { error: 'readonly', kind: it.kind, label: it.label }
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    el.focus()
    const doc = el.ownerDocument
    if (clear) {
      if (typeof el.select === 'function') el.select()
      else {
        const range = doc.createRange()
        range.selectNodeContents(el)
        const sel = doc.getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
      }
    } else if (el.isContentEditable) {
      const range = doc.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      const sel = doc.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
    } else {
      try {
        el.setSelectionRange(el.value.length, el.value.length)
      } catch (e) {
        // email и number не дают поставить курсор: он и так в конце
      }
    }
    const password = (el.getAttribute('type') || '').toLowerCase() === 'password'
    return { kind: it.kind, label: it.label, password, active: deepActive(doc) === el }
  }

  function value(i) {
    const p = pick(i)
    if (p.error) return p
    const el = p.it.field || p.it.target
    const v = el.isContentEditable && !isText(el) ? el.innerText : String(el.value == null ? '' : el.value)
    return { value: v.slice(0, 2000), length: v.length }
  }

  function choose(i, option) {
    const p = pick(i)
    if (p.error) return p
    const el = p.it.field || p.it.target
    if (el.localName !== 'select') return { error: 'notselect', kind: p.it.kind, label: p.it.label }
    const want = clean(option, 200).toLowerCase()
    const opts = Array.from(el.options)
    let found = opts.filter((o) => clean(o.text, 200).toLowerCase() === want || o.value.toLowerCase() === want)
    if (found.length === 0) found = opts.filter((o) => clean(o.text, 200).toLowerCase().includes(want))
    if (found.length !== 1) return { error: 'options', count: found.length, options: opts.slice(0, 40).map((o) => clean(o.text, 40)), total: opts.length }
    el.value = found[0].value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return { chosen: clean(found[0].text, 60), kind: p.it.kind, label: p.it.label }
  }

  function text() {
    return document.body ? String(document.body.innerText).slice(0, 300000) : ''
  }

  /** Ждёт, пока DOM не меняется quiet мс (страница дорисовалась), но не дольше max мс. */
  function settle(quiet, max) {
    return new Promise((resolve) => {
      let timer = 0
      const done = () => {
        obs.disconnect()
        clearTimeout(timer)
        clearTimeout(limit)
        resolve(true)
      }
      const obs = new MutationObserver(() => {
        clearTimeout(timer)
        timer = setTimeout(done, quiet)
      })
      obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
      timer = setTimeout(done, quiet)
      const limit = setTimeout(done, max)
    })
  }

  /** Отпечаток видимого состояния: адрес, текст, значения полей и флажков. Не изменился: действие ничего не сделало. */
  function fingerprint() {
    let s = location.href + '\n' + text()
    for (const el of document.querySelectorAll('input, select, textarea, [aria-expanded], [aria-checked], [aria-selected], [aria-pressed]')) {
      s += '|' + (el.value || '') + (el.checked ? '1' : '0') + (el.getAttribute('aria-expanded') || '') + (el.getAttribute('aria-checked') || '') + (el.getAttribute('aria-selected') || '') + (el.getAttribute('aria-pressed') || '')
    }
    let h = 0
    for (let k = 0; k < s.length; k++) h = (h * 31 + s.charCodeAt(k)) | 0
    return location.href + '#' + h
  }

  function at(x, y) {
    return describe(document.elementFromPoint(x, y))
  }

  globalThis.__deepe = { list, point, center, reveal, textPoint, jsClick, focus, value, choose, text, settle, scrollInfo, fingerprint, at }
  return 'ok'
})()`
