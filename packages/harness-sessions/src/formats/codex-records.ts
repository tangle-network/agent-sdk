const INJECTED_USER_TEXT = /^\s*(?:<[a-z_]+(?:\s[^>]*)?>|# AGENTS\.md instructions)/u

export function codexInjectedUserText(text: string): boolean {
  return INJECTED_USER_TEXT.test(text)
}
