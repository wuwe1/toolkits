export const need = <T extends Element>(selector: string, type: new () => T, within: ParentNode = document): T => {
  const found = within.querySelector(selector)
  if (!(found instanceof type)) throw new Error(`no ${selector}`)
  return found
}

type Made<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K], 'children' | 'style'>>

export const make = <K extends keyof HTMLElementTagNameMap>(
  tag: K, properties: Made<K> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] => {
  const element = Object.assign(document.createElement(tag), properties)
  element.append(...children)
  return element
}

export const message = (error: unknown): string => error instanceof Error ? error.message : String(error)
export const still = matchMedia('(prefers-reduced-motion: reduce)')
