/**
 * Детали поля ввода, общие для всех окон чата: выбор усилия размышления в строке кнопок
 * и рост поля под текст.
 */
import type { SettingsBundle } from '../../shared/api'
import { icon } from './icons'

type Effort = 'off' | 'low' | 'high' | 'max' | 'auto'

const EFFORTS: Array<{ value: Effort; label: string; hint: string }> = [
  { value: 'off', label: 'Без размышления', hint: 'Отвечает сразу, без шага рассуждения: быстрее и дешевле всего' },
  { value: 'low', label: 'Низкое', hint: 'Короткое рассуждение для простых вопросов' },
  { value: 'high', label: 'Обычное', hint: 'Обычное рассуждение на каждый день' },
  { value: 'max', label: 'Максимум', hint: 'Долгое рассуждение для сложных задач: дольше и дороже' },
  { value: 'auto', label: 'Авто', hint: 'Дипи выбирает ступень на каждый ответ: низкую для приветствий, максимум для кода, ошибок и сложных задач' }
]

function effortOf(values: SettingsBundle['values']): Effort {
  if (values['model.thinking'] === false) return 'off'
  const effort = String(values['model.reasoningEffort'] ?? 'high')
  return effort === 'low' || effort === 'max' || effort === 'auto' ? effort : 'high'
}

/**
 * Выбор усилия размышления: те же настройки «Режим размышления» и «Усилие размышления»,
 * что в разделе «Модель», только под рукой. Окно передаёт сюда каждый свежий набор настроек.
 */
export class EffortChip {
  readonly root: HTMLLabelElement
  private readonly select: HTMLSelectElement
  private current: Effort = 'high'

  constructor() {
    this.root = document.createElement('label')
    this.root.className = 'chip-select effort-chip'
    this.select = document.createElement('select')
    this.select.setAttribute('aria-label', 'Усилие размышления')
    for (const item of EFFORTS) {
      const option = document.createElement('option')
      option.value = item.value
      option.textContent = item.label
      option.title = item.hint
      this.select.append(option)
    }
    this.root.append(icon('zap', 14), this.select)
    this.select.addEventListener('change', () => void this.pick(this.select.value as Effort))
    this.paint()
  }

  /** Новые настройки из main: выбор показывает то, что сейчас сохранено. */
  apply(values: SettingsBundle['values']): void {
    this.current = effortOf(values)
    this.paint()
  }

  set disabled(value: boolean) {
    this.select.disabled = value
    this.root.classList.toggle('disabled', value)
  }

  private paint(): void {
    this.select.value = this.current
    const item = EFFORTS.find((e) => e.value === this.current)
    this.root.title = `Усилие размышления: ${item?.label ?? ''}. ${item?.hint ?? ''}`
    this.root.classList.toggle('off', this.current === 'off')
  }

  private async pick(next: Effort): Promise<void> {
    const before = this.current
    this.current = next
    this.paint()
    try {
      if (next === 'off') await window.deepe.setSetting('model.thinking', false)
      else {
        await window.deepe.setSetting('model.reasoningEffort', next)
        await window.deepe.setSetting('model.thinking', true)
      }
    } catch {
      this.current = before
      this.paint()
    }
  }
}

/** Поле растёт под текст до max пикселей, дальше прокручивается. */
export function autosize(input: HTMLTextAreaElement, max: number): void {
  input.style.height = 'auto'
  input.style.height = `${Math.min(max, input.scrollHeight)}px`
}
